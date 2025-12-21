import { Component, signal } from '@angular/core';
import {PoseComponent} from './pose/pose';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [PoseComponent],
  template: `<app-pose></app-pose>`,
  styleUrl: './app.css', // keep if you have global styles
})
export class App {}
