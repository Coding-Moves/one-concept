import { RouteProp, useRoute } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PrimaryButton } from '../components/PrimaryButton';
import { ScreenHeader } from '../components/ScreenHeader';
import { FadeInView, SkeletonQuizCard } from '../components/Skeleton';
import { Surface } from '../components/Surface';
import { MarkdownText, markdownPlainText } from '../components/MarkdownText';
import { UnavailableState } from '../components/UnavailableState';
import { useAuth } from '../context/AuthContext';
import { useOnline } from '../context/ConnectivityContext';
import { useTheme } from '../context/ThemeContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { triggerToggleFeedback } from '../services/feedback';
import { ProfileStackParamList } from './ProfileScreen';
import {
  fetchSubtopicQuiz,
  fetchSubtopicQuizHistory,
  SubtopicQuiz,
  SubtopicQuizAttempt,
  SubtopicQuizAttemptSummary,
  SubtopicQuizUnavailable,
  submitSubtopicQuiz,
} from '../services/subtopicQuizApi';
import { radius, scaleFont, spacing, ThemeColors, typography } from '../theme';

type QuizRoute = RouteProp<ProfileStackParamList, 'SubtopicQuiz'>;

export function SubtopicQuizScreen() {
  const { session } = useAuth();
  const online = useOnline();
  const { completionId, topicName, subtopicName } = useRoute<QuizRoute>().params;
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const userId = session?.user.id;
  const [quiz, setQuiz] = useState<SubtopicQuiz | null>(null);
  const [unavailable, setUnavailable] = useState<SubtopicQuizUnavailable | null>(null);
  const [history, setHistory] = useState<SubtopicQuizAttemptSummary[]>([]);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [attempt, setAttempt] = useState<SubtopicQuizAttempt | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true); setError(null); setAttempt(null); setAnswers({});
    try {
      const [response, past] = await Promise.all([
        fetchSubtopicQuiz(userId, completionId), fetchSubtopicQuizHistory(userId, completionId),
      ]);
      setHistory(Array.isArray(past.items) ? past.items : []);
      if (response.available) { setQuiz(response); setUnavailable(null); }
      else { setQuiz(null); setUnavailable(response); }
    } catch (cause) { setError(cause); }
    finally { setLoading(false); }
  }, [completionId, userId]);

  useEffect(() => { void load(); }, [load]);
  const complete = !!quiz && quiz.questions.every(question => answers[question.id] != null);
  const choose = (questionId: string, option: number) => {
    if (!attempt) {
      triggerToggleFeedback(reducedMotion);
      setAnswers(current => ({ ...current, [questionId]: option }));
    }
  };
  const submit = async () => {
    if (!quiz || !complete || !userId || submitting) return;
    setSubmitting(true); setError(null);
    try {
      const next = await submitSubtopicQuiz(userId, quiz.quiz_id, quiz.questions.map(question => ({
        question_id: question.id, selected_index: answers[question.id],
      })));
      setAttempt(next);
      setHistory(current => [{
        attempt_id: next.attempt_id, attempted_at: next.attempted_at,
        correct_count: next.correct_count, question_count: next.question_count,
      }, ...current]);
    } catch (cause) { setError(cause); }
    finally { setSubmitting(false); }
  };

  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
    <ScreenHeader eyebrow="Optional learning check" title={subtopicName} subtitle={`${topicName} · Your daily learning and streak are unaffected.`} />
    {loading ? (
      <View
        accessibilityLabel="Preparing reviewed quiz questions"
        accessibilityRole="progressbar"
        style={styles.skeletonStack}
      >
        <SkeletonQuizCard />
        <SkeletonQuizCard />
      </View>
    ) : null}
    {!loading && error ? <UnavailableState offline={!online} error={error} message="This optional quiz could not load. Connect and try again." onRetry={load} /> : null}
    {!loading && unavailable ? <Surface tone="subtle" style={styles.unavailable}>
      <Text style={styles.cardTitle}>Quiz preparation in progress</Text>
      <Text style={styles.copy}>{unavailable.detail}</Text>
      <Text style={styles.progress}>{unavailable.reviewed_concepts} of {unavailable.required_concepts} reviewed concepts ready</Text>
      <PrimaryButton label="Check again" onPress={load} />
    </Surface> : null}
    {!loading && quiz ? <FadeInView style={styles.quizContent}>
      {attempt ? <Surface style={styles.result}>
        <Text accessibilityRole="header" style={styles.score}>{attempt.correct_count} / {attempt.question_count} correct</Text>
        <Text style={styles.copy}>Your result is saved. You can retry this same reviewed quiz whenever you want.</Text>
        <PrimaryButton label="Try again" onPress={() => { setAttempt(null); setAnswers({}); }} />
      </Surface> : null}
      {quiz.questions.map((question, position) => {
        const result = attempt?.results.find(item => item.question_id === question.id);
        return <Surface key={question.id} style={styles.question}>
          <Text style={styles.eyebrow}>Question {position + 1} · <MarkdownText value={question.concept_title} style={styles.eyebrow} inline /></Text>
          <MarkdownText value={question.question} style={styles.questionText} />
          <View accessibilityRole="radiogroup" accessibilityLabel={`Answers for question ${position + 1}`} style={styles.options}>
            {question.options.map((option, index) => {
              const selected = answers[question.id] === index;
              const correct = result?.correct_index === index;
              const wrong = !!result && selected && !result.correct;
              const icon = correct ? 'checkmark' : wrong ? 'close' : selected ? 'ellipse' : 'ellipse-outline';
              return <Pressable key={`${question.id}-${index}`} disabled={!!attempt} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: !!attempt }} accessibilityLabel={markdownPlainText(option)} accessibilityHint={attempt ? (correct ? 'Correct answer.' : wrong ? 'Your selected answer was incorrect.' : 'Answer was not selected.') : 'Select this answer.'} onPress={() => choose(question.id, index)} style={[styles.option, selected && styles.selected, correct && styles.correct, wrong && styles.wrong]}>
                <View style={[styles.radioMarker, selected && styles.radioMarkerSelected, correct && styles.radioMarkerCorrect, wrong && styles.radioMarkerWrong]}>
                  <Ionicons name={icon} size={scaleFont(16)} color={correct ? colors.success : wrong ? colors.danger : selected ? colors.quizAccent : colors.textMuted} />
                </View>
                <View style={styles.optionTextWrap}>
                  <MarkdownText value={option} style={[styles.optionText, (selected || correct) && styles.optionSelected]} inline interactiveLinks={false} />
                </View>
              </Pressable>;
            })}
          </View>
        </Surface>;
      })}
      {!attempt ? <PrimaryButton label={submitting ? 'Scoring…' : complete ? 'Submit answers' : `Answer all (${Object.keys(answers).length}/${quiz.questions.length})`} onPress={submit} disabled={!complete || submitting} /> : null}
    </FadeInView> : null}
    {!loading && history.length > 0 ? <Surface tone="subtle" style={styles.history}>
      <Text style={styles.cardTitle}>Previous attempts</Text>
      {history.map(item => <Text key={item.attempt_id} style={styles.historyItem}>{item.correct_count} / {item.question_count} correct · {new Date(item.attempted_at).toLocaleDateString()}</Text>)}
    </Surface> : null}
  </ScrollView>;
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.lg },
  skeletonStack: { gap: spacing.lg },
  quizContent: { gap: spacing.lg },
  unavailable: { gap: spacing.md },
  cardTitle: { ...typography.heading, color: colors.text },
  copy: { color: colors.textSecondary, fontSize: scaleFont(15), lineHeight: scaleFont(22) },
  progress: { color: colors.primary, fontWeight: '700', fontSize: scaleFont(15) },
  result: { gap: spacing.md },
  score: { ...typography.title, color: colors.primary },
  question: { gap: spacing.md },
  eyebrow: { color: colors.textMuted, fontSize: scaleFont(12), fontWeight: '700', letterSpacing: 0.7, textTransform: 'uppercase', flexShrink: 1 },
  questionText: { ...typography.heading, fontSize: scaleFont(18), color: colors.text, flexShrink: 1 },
  options: { gap: spacing.sm },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, borderRadius: radius.md, backgroundColor: colors.surfaceSubtle, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2 },
  selected: { backgroundColor: colors.quizAccentSurface },
  correct: { backgroundColor: colors.successSurface },
  wrong: { backgroundColor: colors.dangerSurface },
  radioMarker: { width: scaleFont(22), height: scaleFont(22), borderRadius: scaleFont(11), alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, flexShrink: 0, marginTop: 1 },
  radioMarkerSelected: { backgroundColor: colors.quizAccentSurface },
  radioMarkerCorrect: { backgroundColor: colors.successSurface },
  radioMarkerWrong: { backgroundColor: colors.dangerSurface },
  optionTextWrap: { flex: 1, minWidth: 0 },
  optionText: { color: colors.textSecondary, fontSize: scaleFont(15), lineHeight: scaleFont(21), flexShrink: 1 },
  optionSelected: { color: colors.text, fontWeight: '700' },
  history: { gap: spacing.sm },
  historyItem: { color: colors.textSecondary, fontSize: scaleFont(14) },
});
