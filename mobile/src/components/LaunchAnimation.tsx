import { useCallback, useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, Easing, Image, Platform, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { brand } from '../theme';

/** Must equal `imageWidth` of expo-splash-screen in app.config.js, so the
 *  native splash hands over to this view without the logo moving. */
const MARK_SIZE = 180;
/** If an image never reports back, start anyway: a logo must not block the app. */
const IMAGE_TIMEOUT_MS = 1200;
/** Ends the animation even if a native callback is lost (app backgrounded mid-launch). */
const HARD_STOP_MS = 4000;
const useNativeDriver = Platform.OS !== 'web';

const LEFT_PAGE = require('../../assets/launch-page-left.png');
const RIGHT_PAGE = require('../../assets/launch-page-right.png');
const WORDMARK = require('../../assets/launch-wordmark.png');

/**
 * Cold-start brand moment. The native splash shows the open book; this view
 * draws the identical book on top of the app, closes it, opens it to reveal
 * the 1, brings in the name, then fades to the first screen. The app mounts
 * and loads underneath the whole time, so this adds no loading of its own.
 * With the system's reduced-motion setting on, it only fades.
 */
export function LaunchAnimation({ onDone }: { onDone: () => void }) {
  const pages = useRef(new Animated.Value(1)).current;
  const name = useRef(new Animated.Value(0)).current;
  const cover = useRef(new Animated.Value(1)).current;
  const pending = useRef(3);
  const started = useRef(false);
  const finished = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onDoneRef.current();
  }, []);

  const start = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    const reduced = await AccessibilityInfo.isReduceMotionEnabled().catch(() => false);
    if (finished.current) return;
    await SplashScreen.hideAsync().catch(() => {});
    if (finished.current) return;

    const fadeOut = Animated.timing(cover, {
      toValue: 0, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver,
    });
    if (reduced) {
      name.setValue(1);
      Animated.sequence([Animated.delay(500), fadeOut]).start(finish);
      return;
    }
    Animated.sequence([
      Animated.delay(140),
      Animated.timing(pages, {
        toValue: 0.05, duration: 230, easing: Easing.in(Easing.cubic), useNativeDriver,
      }),
      Animated.delay(70),
      Animated.parallel([
        Animated.timing(pages, {
          toValue: 1, duration: 560, easing: Easing.out(Easing.back(1.1)), useNativeDriver,
        }),
        Animated.timing(name, {
          toValue: 1, duration: 320, delay: 260, easing: Easing.out(Easing.cubic), useNativeDriver,
        }),
      ]),
      Animated.delay(420),
      fadeOut,
    ]).start(finish);
  }, [cover, finish, name, pages]);

  const imageSettled = useCallback(() => {
    pending.current -= 1;
    if (pending.current <= 0) void start();
  }, [start]);

  useEffect(() => {
    const begin = setTimeout(() => void start(), IMAGE_TIMEOUT_MS);
    const stop = setTimeout(() => {
      SplashScreen.hideAsync().catch(() => {});
      finish();
    }, HARD_STOP_MS);
    return () => { clearTimeout(begin); clearTimeout(stop); };
  }, [finish, start]);

  const turn = { transform: [{ scaleX: pages }] };
  const nameMotion = {
    opacity: name,
    transform: [{ translateY: name.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
  };

  return (
    <Animated.View
      testID="launch-animation"
      style={[styles.cover, { opacity: cover }]}
      accessible
      accessibilityViewIsModal
      accessibilityLabel="One Concept"
      aria-modal
      importantForAccessibility="yes"
    >
      <StatusBar style="light" />
      <View
        style={styles.mark}
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <Animated.Image source={LEFT_PAGE} style={[styles.page, turn]} fadeDuration={0} onLoad={imageSettled} onError={imageSettled} />
        <Animated.Image source={RIGHT_PAGE} style={[styles.page, turn]} fadeDuration={0} onLoad={imageSettled} onError={imageSettled} />
      </View>
      <Animated.View
        style={[styles.name, nameMotion]}
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <Image source={WORDMARK} style={styles.wordmark} fadeDuration={0} onLoad={imageSettled} onError={imageSettled} />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cover: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: brand.background,
    zIndex: 10,
    elevation: 10,
  },
  mark: { width: MARK_SIZE, height: MARK_SIZE },
  page: { position: 'absolute', top: 0, left: 0, width: MARK_SIZE, height: MARK_SIZE },
  // Placed from the centre line so the name never shifts the book.
  name: { position: 'absolute', top: '50%', marginTop: MARK_SIZE / 2 - 18 },
  wordmark: { width: 240, height: 60 },
});
