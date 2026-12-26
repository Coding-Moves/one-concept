import { Ionicons } from '@expo/vector-icons';
import { useMemo, useRef } from 'react';
import { Animated, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { useProgress } from '../context/ProgressContext';
import { useTheme } from '../context/ThemeContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { triggerToggleFeedback } from '../services/feedback';
import { scaleIcon, scaleFont, radius, spacing, ThemeColors } from '../theme';
import { Concept } from '../types';

function usePop(reducedMotion: boolean) {
  const scale = useRef(new Animated.Value(1)).current;
  const pop = () => {
    if (reducedMotion) return;
    scale.setValue(0.7);
    Animated.spring(scale, {
      toValue: 1,
      friction: 3,
      tension: 300,
      useNativeDriver: true,
    }).start();
  };
  return { scale, pop };
}

/** Like / save / share bar under the daily concept, DevBytes-style. */
export function ConceptActions({ concept }: { concept: Concept }) {
  const { progress, toggleLike, toggleBookmark } = useProgress();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const reducedMotion = useReducedMotion();

  const liked = progress.likes.includes(concept.id);
  const saved = progress.bookmarks.includes(concept.id);
  // Others' likes (from the server) plus the viewer's own, optimistically — so
  // the number ticks up/down the instant you tap (issue #95). Hidden at zero.
  const likeTotal = (concept.likeCount ?? 0) + (liked ? 1 : 0);
  const like = usePop(reducedMotion);
  const save = usePop(reducedMotion);

  const onShare = async () => {
    try {
      await Share.share({
        title: concept.title,
        message: `${concept.title} — ${concept.summary}\n\nLearned with One Concept.`,
      });
    } catch {
      // Sharing unavailable on this platform (e.g. some browsers) — ignore.
    }
  };

  return (
    <View style={styles.bar}>
      <Pressable
        onPress={() => {
          toggleLike(concept.id);
          like.pop();
          triggerToggleFeedback(reducedMotion);
        }}
        style={[styles.action, styles.likeAction, liked && styles.likeActionActive]}
        accessibilityRole="button"
        accessibilityLabel={liked ? 'Unlike' : 'Like'}
        accessibilityState={{ selected: liked }}
      >
        <Animated.View style={{ transform: [{ scale: like.scale }] }}>
          <Ionicons
            name={liked ? 'heart' : 'heart-outline'}
            size={scaleIcon(22)}
            color={liked ? colors.like : colors.textSecondary}
          />
        </Animated.View>
        {likeTotal > 0 ? <Text style={[styles.likeCount, liked && { color: colors.like }]}>{likeTotal}</Text> : null}
      </Pressable>

      <Pressable
        onPress={() => {
          toggleBookmark(concept.id, concept.title, concept.category);
          save.pop();
          triggerToggleFeedback(reducedMotion);
        }}
        style={[styles.action, styles.saveAction, saved && styles.saveActionActive]}
        accessibilityRole="button"
        accessibilityLabel={saved ? 'Remove from saved' : 'Save for later'}
        accessibilityState={{ selected: saved }}
      >
        <Animated.View style={{ transform: [{ scale: save.scale }] }}>
          <Ionicons
            name={saved ? 'bookmark' : 'bookmark-outline'}
            size={scaleIcon(20)}
            color={saved ? colors.savedAccent : colors.textSecondary}
          />
        </Animated.View>
        <Text style={[styles.actionLabel, saved && { color: colors.savedAccent }]}>{saved ? 'Saved' : 'Save'}</Text>
      </Pressable>

      <Pressable
        onPress={onShare}
        style={styles.action}
        accessibilityRole="button"
        accessibilityLabel="Share"
      >
        <Ionicons name="share-social-outline" size={scaleIcon(20)} color={colors.textSecondary} />
      </Pressable>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    bar: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      backgroundColor: colors.surface,
      borderRadius: radius.pill,
      padding: spacing.xs,
      gap: spacing.xs,
    },
    action: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.pill,
      minHeight: 40,
      justifyContent: 'center',
    },
    likeAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    likeActionActive: {
      backgroundColor: colors.dangerSurface,
    },
    saveAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    saveActionActive: {
      backgroundColor: colors.savedAccentSurface,
    },
    actionLabel: {
      fontSize: scaleFont(13),
      fontWeight: '600',
      color: colors.textSecondary,
    },
    likeCount: {
      fontSize: scaleFont(13),
      fontWeight: '600',
      color: colors.textSecondary,
    },
  });
