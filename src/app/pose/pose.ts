import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  ViewChild,
} from '@angular/core';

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

  status = 'Idle';
  running = false;

  fps = 0;
  poseCount = 0;
  leftHipText = '-';

  private poseLandmarker: PoseLandmarker | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private lastTs = 0;
  private drawingUtils: DrawingUtils | null = null;

  // Prefer relative paths in Angular (better with deployments under subpaths)
  private modelAssetPath = 'assets/mediapipe/models/pose_landmarker_lite.task'; // 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/
  private wasmPath = 'assets/mediapipe/wasm'; // 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm'

  async ngAfterViewInit(): Promise<void> {
    // Do nothing here; wait until we have a video stream to size canvas properly.
  }

  ngOnDestroy(): void {
    this.stop();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.status = 'Starting...';

    try {
      // 1) Load PoseLandmarker once
      if (!this.poseLandmarker) {
        this.status = 'Loading model (local assets)...';

        const vision = await FilesetResolver.forVisionTasks(this.wasmPath);

        // Try GPU first, fallback to CPU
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
      this.status = 'Requesting camera...';
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false,
      });

      const video = this.videoRef.nativeElement;
      video.srcObject = this.stream;

      // Wait until the browser has video data (videoWidth/videoHeight become non-zero)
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

      // 4) Start render loop
      this.status = 'Running';
      this.lastTs = performance.now();
      this.loop();
    } catch (err: any) {
      console.error(err);
      this.status = `Error: ${err?.message ?? err}`;
      this.running = false;
    }
  }

  stop(): void {
    this.running = false;
    this.status = 'Stopped';

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    this.poseCount = 0;
    this.leftHipText = '-';
    this.fps = 0;

    const canvas = this.canvasRef?.nativeElement;
    const ctx = canvas?.getContext('2d');
    if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  private loop = (): void => {
    if (!this.running) return;

    const video = this.videoRef.nativeElement;
    const canvas = this.canvasRef.nativeElement;
    const ctx = canvas.getContext('2d');
    const landmarker = this.poseLandmarker;
    const drawingUtils = this.drawingUtils;

    if (!ctx || !landmarker || !drawingUtils) {
      this.status = 'Not ready (missing ctx/landmarker)';
      this.running = false;
      return;
    }

    const now = performance.now();
    const dt = now - this.lastTs;
    this.lastTs = now;
    this.fps = Math.round(1000 / Math.max(dt, 1));

    // IMPORTANT: detectForVideo expects a monotonic timestamp (ms)
    const result: PoseLandmarkerResult = landmarker.detectForVideo(video, now);
    // console.log(result.landmarks)
    if (result.landmarks?.[0]) {
      // console.log('LM[0] (first pose) =', result.landmarks[0]);
      console.log('Left hip (23) =', result.landmarks[0][23]);
      console.log('Right hip (24) =', result.landmarks[0][24]);
    }

    // Example to extract relevant feature landmarks
    // 1) 33 landmarks for person 0
    const lm = result.landmarks?.[0]; // Landmark[] | undefined

    // 2) From this I could then build new “Feature-Vektors” (z.B. hip, knee, ankle)
    if (lm) {
      const idx = {
        leftHip: 23,
        rightHip: 24,
        leftKnee: 25,
        rightKnee: 26,
        leftAnkle: 27,
        rightAnkle: 28,
      };

      const featureVector = [
        lm[idx.rightHip].x, lm[idx.rightHip].y, lm[idx.rightHip].z,
        lm[idx.leftKnee].x, lm[idx.leftKnee].y, lm[idx.leftKnee].z,
        lm[idx.leftAnkle].x, lm[idx.leftAnkle].y, lm[idx.leftAnkle].z,
      ];

      // console.log('features', featureVector);
    }

    // Clear overlay
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    this.poseCount = result.landmarks?.length ?? 0;

    if (this.poseCount > 0 && result.landmarks[0]) {
      const landmarks = result.landmarks[0];

      drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS);
      drawingUtils.drawLandmarks(landmarks, { radius: 3 });

      // Left hip index 23
      const leftHip = landmarks[23];
      this.leftHipText =
        `x=${leftHip.x.toFixed(3)}, y=${leftHip.y.toFixed(3)}, ` +
        `vis=${(leftHip.visibility ?? 0).toFixed(2)}`;
    } else {
      this.leftHipText = '-';
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  private resizeCanvasToVideo(): void {
    const video = this.videoRef?.nativeElement;
    const canvas = this.canvasRef?.nativeElement;
    if (!video || !canvas) return;

    // Use actual video pixel dimensions
    const w = video.videoWidth || 1280;
    const h = video.videoHeight || 720;
    canvas.width = w;
    canvas.height = h;
  }
}
