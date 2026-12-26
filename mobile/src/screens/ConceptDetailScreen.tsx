import { useRefreshControl } from '../hooks/useRefreshControl';
import { Ionicons } from '@expo/vector-icons';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ConceptActions } from '../components/ConceptActions';
import { ConceptCard } from '../components/ConceptCard';
import { LessonResources } from '../components/LessonResources';
import { FadeInView, SkeletonBlock, SkeletonConceptCard } from '../components/Skeleton';
import { UnavailableState } from '../components/UnavailableState';
import { useOnline } from '../context/ConnectivityContext';
import { useTheme } from '../context/ThemeContext';
import { CONCEPTS_BY_ID } from '../data/concepts';
import { fetchConcept, isConceptUnavailable } from '../services/conceptApi';
import { RootStackParamList } from '../navigation';
import { radius, scaleFont, scaleIcon, spacing, ThemeColors, typography } from '../theme';
import { Concept } from '../types';

type Status = 'loading' | 'ready' | 'error';

/** Full-concept modal opened from a History or Saved card. */
export function ConceptDetailScreen() {
  const navigation = useNavigation();
  const { params } = useRoute<RouteProp<RootStackParamList, 'ConceptDetail'>>();
  const { conceptId } = params;
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [concept, setConcept] = useState<Concept | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<unknown>(null);
  const online = useOnline();
  const request = useRef(0);
  const refreshUI = useRefreshControl('lesson', async () => {
    const current = ++request.current;
    try {
      const next = await fetchConcept(conceptId, undefined, true);
      if (request.current === current) { setConcept(next); setFailure(null); setStatus('ready'); }
    } catch (cause) {
      if (request.current === current && isConceptUnavailable(cause)) {
        setConcept(null);
        setFailure(cause);
        setStatus('error');
      }
      throw cause;
    }
  });

  useEffect(() => {
    let active = true;
    const current = ++request.current;
    setStatus('loading');
    setFailure(null);
    fetchConcept(conceptId, (cached) => {
      if (active && current === request.current) {
        setConcept(cached);
        setStatus('ready');
      }
    })
      .then((c) => {
        if (active && current === request.current) {
          setConcept(c);
          setStatus('ready');
        }
      })
      .catch((cause: unknown) => {
        // Demo fallback may cover an offline miss, never a server-confirmed removal.
        const local = isConceptUnavailable(cause) ? undefined : CONCEPTS_BY_ID.get(conceptId);
        if (!active || current !== request.current) return;
        setFailure(cause);
        if (local) {
          setConcept(local);
          setStatus('ready');
        } else {
          setConcept(null);
          setStatus('error');
        }
      });
    return () => {
      active = false;
      request.current++;
    };
  }, [conceptId, attempt]);

  return (
    <View style={styles.screen}>
      <View style={styles.topBar}>
        <Text style={styles.heading} maxFontSizeMultiplier={1.5}>
          Concept
        </Text>
        <Pressable
          onPress={() => navigation.goBack()}
          style={({ pressed }) => [styles.closeButton, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <Ionicons name="close" size={scaleIcon(24)} color={colors.text} />
        </Pressable>
      </View>

      {status === 'loading' ? (
        <ScrollView contentContainerStyle={styles.content} accessibilityLabel="Loading concept">
          <SkeletonConceptCard />
          <SkeletonBlock style={{ width: 220, height: 48, borderRadius: radius.pill }} />
          <SkeletonBlock style={{ width: '100%', height: 112, borderRadius: radius.lg }} />
        </ScrollView>
      ) : status === 'error' || !concept ? (
        <View style={styles.center}>
          <UnavailableState
            offline={!online}
            error={failure}
            message="This concept couldn’t be loaded. Check your connection and try again."
            onRetry={() => setAttempt((value) => value + 1)}
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content} refreshControl={refreshUI.control}>
          {refreshUI.action}
          <FadeInView style={styles.readyStack}>
            <ConceptCard concept={concept} />
            <ConceptActions concept={concept} />
            <LessonResources concept={concept} />
          </FadeInView>
        </ScrollView>
      )}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      padding: spacing.lg,
    },
    heading: { ...typography.title, fontSize: scaleFont(22), color: colors.text, flexShrink: 1 },
    closeButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
    readyStack: { gap: spacing.md },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.xl },
  });
