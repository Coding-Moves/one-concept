import { ReactNode, useEffect, useMemo, useRef } from 'react';
import { Animated, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { motion, radius, spacing, ThemeColors } from '../theme';

/** A pulsing placeholder block, sized by the caller. */
export function SkeletonBlock({ style }: { style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(reducedMotion ? 0.7 : 0.45)).current;

  useEffect(() => {
    if (reducedMotion) {
      opacity.setValue(0.7);
      return;
    }
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 650, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.45, duration: 650, useNativeDriver: true }),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, [opacity, reducedMotion]);

  return (
    <Animated.View
      style={[styles.block, { backgroundColor: colors.skeleton }, style, { opacity }]}
    />
  );
}

/** Smooth opacity entrance used when skeletons transition into real content without CLS. */
export function FadeInView({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reducedMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;

  useEffect(() => {
    if (reducedMotion) {
      opacity.setValue(1);
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: 1,
      duration: motion.standard,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [opacity, reducedMotion]);

  return <Animated.View style={[style, { opacity }]}>{children}</Animated.View>;
}

/** Skeleton mirroring the ConceptCard layout, shown while progress loads. */
export function SkeletonConceptCard() {
  const { colors } = useTheme();
  const themed = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={themed.card}>
      <SkeletonBlock style={{ width: 120, height: 24, borderRadius: radius.pill }} />
      <SkeletonBlock style={{ width: '60%', height: 26 }} />
      <SkeletonBlock style={{ width: '100%', height: 16 }} />
      <SkeletonBlock style={{ width: '100%', height: 16 }} />
      <SkeletonBlock style={{ width: '80%', height: 16 }} />
      <SkeletonBlock style={{ width: '100%', height: 72, borderRadius: radius.md }} />
    </View>
  );
}

/** Skeleton mirroring a history list row. */
export function SkeletonRow() {
  const { colors } = useTheme();
  const themed = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={themed.row}>
      <View style={styles.rowText}>
        <SkeletonBlock style={{ width: '50%', height: 18 }} />
        <SkeletonBlock style={{ width: '30%', height: 13 }} />
      </View>
      <SkeletonBlock style={{ width: 64, height: 13 }} />
    </View>
  );
}

/** Layout-matched skeleton mirroring AnalyticsScreen cards to avoid CLS. */
export function SkeletonAnalytics() {
  const { colors } = useTheme();
  const themed = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={styles.sectionStack} accessibilityLabel="Loading analytics">
      <View style={styles.metricsGrid}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={themed.metricCard}>
            <SkeletonBlock style={{ width: '52%', height: 22 }} />
            <SkeletonBlock style={{ width: '74%', height: 13 }} />
          </View>
        ))}
      </View>
      <SkeletonBlock style={{ width: 120, height: 14 }} />
      <View style={themed.card}>
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <View key={i} style={styles.activityLine}>
            <SkeletonBlock style={{ width: 64, height: 15 }} />
            <SkeletonBlock style={{ width: '48%', height: 13 }} />
          </View>
        ))}
        <SkeletonBlock style={{ width: '65%', height: 12 }} />
      </View>
      <SkeletonBlock style={{ width: 140, height: 14 }} />
      <View style={themed.card}>
        <View style={styles.activityLine}>
          <SkeletonBlock style={{ width: 130, height: 20 }} />
          <SkeletonBlock style={{ width: 72, height: 14 }} />
        </View>
        <SkeletonBlock style={{ width: '88%', height: 15 }} />
      </View>
      <SkeletonBlock style={{ width: 170, height: 14 }} />
      <View style={themed.card}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={styles.activityLine}>
            <SkeletonBlock style={{ width: '46%', height: 15 }} />
            <SkeletonBlock style={{ width: 76, height: 13 }} />
          </View>
        ))}
      </View>
    </View>
  );
}

/** Layout-matched skeleton mirroring a Learning Path quiz row. */
export function SkeletonPathRow() {
  const { colors } = useTheme();
  const themed = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={themed.pathRow}>
      <SkeletonBlock style={{ width: 28, height: 28, borderRadius: radius.pill }} />
      <View style={styles.rowText}>
        <SkeletonBlock style={{ width: '58%', height: 17 }} />
        <SkeletonBlock style={{ width: '72%', height: 13 }} />
      </View>
      <SkeletonBlock style={{ width: 18, height: 18, borderRadius: radius.sm }} />
    </View>
  );
}

/** Layout-matched skeleton mirroring a Quiz question card and 4 options. */
export function SkeletonQuizCard() {
  const { colors } = useTheme();
  const themed = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={themed.card}>
      <SkeletonBlock style={{ width: '48%', height: 13 }} />
      <SkeletonBlock style={{ width: '92%', height: 20 }} />
      <SkeletonBlock style={{ width: '70%', height: 20 }} />
      <View style={styles.quizOptions}>
        {[0, 1, 2, 3].map((i) => (
          <SkeletonBlock key={i} style={{ width: '100%', height: 48, borderRadius: radius.md }} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: radius.sm,
  },
  rowText: {
    gap: spacing.sm,
    flex: 1,
  },
  sectionStack: {
    gap: spacing.lg,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  activityLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
  },
  quizOptions: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
});

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: spacing.lg,
      gap: spacing.md,
    },
    metricCard: {
      flex: 1,
      minWidth: 145,
      minHeight: 78,
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: spacing.md,
      justifyContent: 'center',
      gap: spacing.xs + 2,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.surface,
      borderRadius: radius.md,
      padding: spacing.md,
    },
    pathRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: spacing.md,
      minHeight: 74,
    },
  });
