import { LayoutAnimation, Platform, Vibration } from 'react-native';
import { motion } from '../theme';

/**
 * Runs a subtle layout/opacity transition when the platform supports it and
 * the user has not requested reduced motion.
 */
export function animateLayout(reducedMotion: boolean): void {
  if (reducedMotion || Platform.OS === 'web') return;
  try {
    LayoutAnimation.configureNext(
      LayoutAnimation.create(
        motion.standard,
        LayoutAnimation.Types.easeInEaseOut,
        LayoutAnimation.Properties.opacity
      )
    );
  } catch {
    // Ignore unsupported animation environments (e.g., headless tests).
  }
}

/**
 * Subtle tactile tap confirmation for immediate toggle controls without
 * introducing a new native dependency. Android supports millisecond-level
 * pulses via Vibration.vibrate(10); iOS omits Vibration because its default
 * pulse is fixed at 400ms.
 */
export function triggerToggleFeedback(reducedMotion: boolean): void {
  if (reducedMotion || Platform.OS !== 'android') return;
  try {
    Vibration.vibrate(10);
  } catch {
    // Ignore when vibration permission/hardware is unavailable.
  }
}
