import {
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  ViewChild,
  inject,
  signal,
} from '@angular/core';
import { NgZone } from '@angular/core';

import {
  DrawingUtils,
  FilesetResolver,
  PoseLandmarker,
  PoseLandmarkerResult,
} from '@mediapipe/tasks-vision';

@Component({
  selector: 'app-pose',
  templateUrl: './pose.component.html',
  styleUrls: ['./pose.component.css'],
})
export class PoseComponent implements AfterViewInit, OnDestroy {
  @ViewChild('video', { static: true }) videoRef!: ElementRef<HTMLVideoElement>;
  @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('fileInput', { static: true }) fileInputRef!: ElementRef<HTMLInputElement>;

  private zone = inject(NgZone);
  private destroyRef = inject(DestroyRef);

  readonly status = signal('Idle');
  readonly moving = signal(false);
  readonly fps = signal(0);
  readonly poseCount = signal(0);
  readonly leftHipText = signal('-');

  private poseLandmarker: PoseLandmarker | null = null;
  private stream: MediaStream | null = null;
  private fileObjectUrl: string | null = null;
  private rafId: number | null = null;
  private lastTs = 0;
  private drawingUtils: DrawingUtils | null = null;

  private lastUiTs = 0;
  private readonly uiEveryMs = 80;

  private modelAssetPath = 'assets/mediapipe/models/pose_landmarker_lite.task';
  private wasmPath = 'assets/mediapipe/wasm';

  async ngAfterViewInit(): Promise<void> {
    this.destroyRef.onDestroy(() => this.stop());
  }

  ngOnDestroy(): void {
    this.stop();
  }

  async start(): Promise<void> {
    if (this.moving()) return;
    this.moving.set(true);
    this.status.set('Starting...');

    try {
      await this.ensureModel();

      this.status.set('Requesting camera...');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false,
      });

      const video = this.videoRef.nativeElement;
      video.srcObject = this.stream;
      video.src = '';

      await this.waitForVideoReady(video);
      await video.play();
      await this.startRenderLoop();
    } catch (err: unknown) {
      console.error(err);
      this.status.set(`Error: ${err instanceof Error ? err.message : err}`);
      this.moving.set(false);
    }
  }

  openFilePicker(): void {
    this.fileInputRef.nativeElement.value = '';
    this.fileInputRef.nativeElement.click();
  }

  async onFileSelected(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;

    if (this.moving()) this.stop();
    this.moving.set(true);
    this.status.set('Loading video...');

    try {
      await this.ensureModel();

      if (this.fileObjectUrl) {
        URL.revokeObjectURL(this.fileObjectUrl);
      }
      this.fileObjectUrl = URL.createObjectURL(file);

      const video = this.videoRef.nativeElement;
      video.srcObject = null;
      video.src = this.fileObjectUrl;

      await this.waitForVideoReady(video);
      await video.play();
      video.addEventListener('ended', () => this.stop(), { once: true });

      await this.startRenderLoop();
    } catch (err: unknown) {
      console.error(err);
      this.status.set(`Error: ${err instanceof Error ? err.message : err}`);
      this.moving.set(false);
    }
  }

  stop(): void {
    this.moving.set(false);
    this.status.set('Stopped');

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    const video = this.videoRef?.nativeElement;
    if (video) {
      video.pause();
      video.srcObject = null;
      video.src = '';
    }

    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }

    this.poseCount.set(0);
    this.leftHipText.set('-');
    this.fps.set(0);

    const canvas = this.canvasRef?.nativeElement;
    const ctx = canvas?.getContext('2d');
    if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  private async ensureModel(): Promise<void> {
    if (this.poseLandmarker) return;
    this.status.set('Loading model (local assets)...');
    const vision = await FilesetResolver.forVisionTasks(this.wasmPath);
    try {
      this.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: this.modelAssetPath, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
    } catch (gpuErr) {
      console.warn('GPU init failed, falling back to CPU.', gpuErr);
      this.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: this.modelAssetPath, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
    }
  }

  private waitForVideoReady(video: HTMLVideoElement): Promise<void> {
    return new Promise((resolve, reject) => {
      const onLoaded = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
        resolve();
      };
      const onError = () => {
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
        reject(new Error('Failed to load video'));
      };
      video.addEventListener('loadeddata', onLoaded);
      video.addEventListener('error', onError);
    });
  }

  private async startRenderLoop(): Promise<void> {
    this.resizeCanvasToVideo();
    const canvas = this.canvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get 2D canvas context');
    this.drawingUtils = new DrawingUtils(ctx);

    this.status.set('Running');
    this.lastTs = performance.now();
    this.lastUiTs = 0;

    this.zone.runOutsideAngular(() => {
      this.loop();
    });
  }

  private loop = (): void => {
    if (!this.moving()) return;

    const video = this.videoRef.nativeElement;
    const canvas = this.canvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    const landmarker = this.poseLandmarker;
    const drawingUtils = this.drawingUtils;

    if (!ctx || !landmarker || !drawingUtils) {
      this.status.set('Not ready (missing ctx/landmarker)');
      this.moving.set(false);
      return;
    }

    const now = performance.now();
    const dt = now - this.lastTs;
    this.lastTs = now;

    const result: PoseLandmarkerResult = landmarker.detectForVideo(video, now);

    // Clear overlay
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const count = result.landmarks?.length ?? 0;

    if (count > 0 && result.landmarks?.[0]) {
      const landmarks = result.landmarks[0];

      drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS);
      drawingUtils.drawLandmarks(landmarks, { radius: 3 });

      const leftHip = landmarks[23];
      const hipText =
        `x=${leftHip.x.toFixed(3)}, y=${leftHip.y.toFixed(3)}, ` +
        `vis=${(leftHip.visibility ?? 0).toFixed(2)}`;

      // ✅ UI Updates throttlen, damit Signals nicht 60x/s ballern (optional aber empfohlen)
      if (now - this.lastUiTs >= this.uiEveryMs) {
        this.lastUiTs = now;
        this.fps.set(Math.round(1000 / Math.max(dt, 1)));
        this.poseCount.set(count);
        this.leftHipText.set(hipText);
      }
    } else {
      if (now - this.lastUiTs >= this.uiEveryMs) {
        this.lastUiTs = now;
        this.fps.set(Math.round(1000 / Math.max(dt, 1)));
        this.poseCount.set(0);
        this.leftHipText.set('-');
      }
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  private resizeCanvasToVideo(): void {
    const video = this.videoRef?.nativeElement;
    const canvas = this.canvasRef?.nativeElement;
    if (!video || !canvas) return;

    const w = video.videoWidth || 1280;
    const h = video.videoHeight || 720;
    canvas.width = w;
    canvas.height = h;
  }
}
