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

  private zone = inject(NgZone);
  private destroyRef = inject(DestroyRef);

  // ✅ Signals für UI
  readonly status = signal('Idle');
  readonly moving = signal(false);

  readonly fps = signal(0);
  readonly poseCount = signal(0);
  readonly leftHipText = signal('-');

  private poseLandmarker: PoseLandmarker | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private lastTs = 0;
  private drawingUtils: DrawingUtils | null = null;

  // optional: UI-Update throttlen (z.B. nur ~10-20x pro Sekunde)
  private lastUiTs = 0;
  private readonly uiEveryMs = 80;

  private modelAssetPath = 'assets/mediapipe/models/pose_landmarker_lite.task';
  private wasmPath = 'assets/mediapipe/wasm';

  async ngAfterViewInit(): Promise<void> {
    // nichts: start() macht setup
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
      // 1) Load PoseLandmarker once
      if (!this.poseLandmarker) {
        this.status.set('Loading model (local assets)...');

        const vision = await FilesetResolver.forVisionTasks(this.wasmPath);

        try {
          this.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: this.modelAssetPath,
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numPoses: 1,
          });
        } catch (gpuErr) {
          console.warn('GPU init failed, falling back to CPU.', gpuErr);
          this.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: this.modelAssetPath,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numPoses: 1,
          });
        }
      }

      // 2) Start camera
      this.status.set('Requesting camera...');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false,
      });

      const video = this.videoRef.nativeElement;
      video.srcObject = this.stream;

      await new Promise<void>((resolve) => {
        const onLoadedData = () => {
          video.removeEventListener('loadeddata', onLoadedData);
          resolve();
        };
        video.addEventListener('loadeddata', onLoadedData);
      });

      await video.play();

      // 3) Setup canvas and drawing utils
      this.resizeCanvasToVideo();
      const canvas = this.canvasRef.nativeElement;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not get 2D canvas context');
      this.drawingUtils = new DrawingUtils(ctx);

      // 4) Start render loop outside Angular (zoneless-friendly)
      this.status.set('Running');
      this.lastTs = performance.now();
      this.lastUiTs = 0;

      this.zone.runOutsideAngular(() => {
        this.loop();
      });
    } catch (err: any) {
      console.error(err);
      this.status.set(`Error: ${err?.message ?? err}`);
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

    this.poseCount.set(0);
    this.leftHipText.set('-');
    this.fps.set(0);

    const canvas = this.canvasRef?.nativeElement;
    const ctx = canvas?.getContext('2d');
    if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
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
