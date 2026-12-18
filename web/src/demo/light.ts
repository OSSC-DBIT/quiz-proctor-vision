/* Lighting help shared by the examples: a plain tip for the student, and the screen as a light. */
import type { Light } from '../lighting';

const TIPS: Record<Light, string | null> = {
  good: null,
  dark: 'It is too dark to see your face clearly. Turn on a light in front of you. The screen has turned bright to help.',
  backlit: 'There is bright light behind you, so your face is in shadow. Face the window or lamp instead, or close the curtain behind you.',
  bright: 'Your face is too bright. Move out of direct sunlight or away from the lamp.',
};

export const lightTip = (light: Light): string | null => TIPS[light];

export const LIGHT_LABEL: Record<Light, string> = { good: 'Good', dark: 'Too dark', backlit: 'Light behind you', bright: 'Too bright' };

/**
 * Turns the page white when the face is dark or backlit for 2 s (the screen lights the face, like a
 * phone's selfie flash) and back after 5 s of good light, so it does not flicker.
 */
export class ScreenLight {
  private poorSince: number | null = null;
  private goodSince: number | null = null;
  enabled = true;

  update(light: Light, now = Date.now()): boolean {
    const poor = light === 'dark' || light === 'backlit';
    const on = document.body.classList.contains('fill-light');
    if (poor) {
      this.goodSince = null;
      this.poorSince ??= now;
      if (this.enabled && !on && now - this.poorSince >= 2000) document.body.classList.add('fill-light');
    } else {
      this.poorSince = null;
      this.goodSince ??= now;
      if (on && now - this.goodSince >= 5000) document.body.classList.remove('fill-light');
    }
    if (!this.enabled) document.body.classList.remove('fill-light');
    return document.body.classList.contains('fill-light');
  }

  off(): void {
    document.body.classList.remove('fill-light');
    this.poorSince = this.goodSince = null;
  }
}
