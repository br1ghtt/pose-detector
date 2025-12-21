# Angular + MediaPipe Pose Landmarker 

Angular 21 application demonstrating MediaPipe Pose Landmarker with a `requestAnimationFrame` render loop, HTML video/canvas elements, and Angular Signals for UI state—fully zoneless for optimal high-frequency performance.

This project explores MediaPipe Pose Landmarker integration for real-time pose detection in a private fitness or motion analysis application.

---

## Key Features

- 🎥 Live webcam feed via native `<video>` element
- 🎨 Real-time pose landmarks/skeleton rendered on `<canvas>` overlay
- 🧠 MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`) for 33 3D body landmarks
- ⚡ `requestAnimationFrame` loop for 60fps rendering
- 🔄 Pure Angular Signals for reactive UI (pose confidence, detection state)
- 🚫 Zoneless change detection (Angular 21 default, no Zone.js in render loop)

---

## Example
![img.png](img.png)
