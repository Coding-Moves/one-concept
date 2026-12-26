import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import { useMemo } from 'react';
import { Alert, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { ScreenHeader } from '../components/ScreenHeader';
import { Surface } from '../components/Surface';
import { SUPPORT_EMAIL } from '../components/support';
import { API_BASE_URL } from '../api/client';
import { authLandingUrl } from '../services/authRedirect';
import { scaleIcon, scaleFont, radius, spacing, ThemeColors, typography } from '../theme';
import { ProfileStackParamList } from './ProfileScreen';

const HOW_IT_WORKS = [
  'Each day you get one concept, drawn from the topics you follow.',
  'Read it in under a minute — a plain explanation plus a concrete example.',
  'Mark it learned to keep your streak, and like or save the ones you love.',
];

const GITHUB_ORG = 'https://github.com/Coding-Moves';
const CODING_MOVES_PRODUCT_URL = 'https://codingmoves.com/product';
const DEFAULT_PUBLIC_SITE_URL = 'https://review.oneconcept.codingmoves.com';
const REVIEW_INFO_URL = `${(process.env.EXPO_PUBLIC_WEB_BASE_URL || DEFAULT_PUBLIC_SITE_URL).replace(/\/$/, '')}/about.html`;
const PORTFOLIO_URL = 'https://muawiya-contact.github.io/muawiya-portfolio/';
const ISSUES_URL = 'https://github.com/Coding-Moves/one-concept/issues/new';
const FEEDBACK_EMAIL = SUPPORT_EMAIL;

function privacyUrl(): string {
  return authLandingUrl('privacy', API_BASE_URL)
    ?? `${DEFAULT_PUBLIC_SITE_URL}/privacy`;
}

/**
 * Open a URL, falling back to an alert if nothing can handle it — most likely
 * a mailto: on a device with no mail app. The fallback shows the destination
 * (email or link) so the tap is never a dead end.
 */
function openURL(url: string, fallback: string) {
  Linking.openURL(url).catch(() => {
    Alert.alert("Couldn't open that", fallback);
  });
}

export function AboutScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<ProfileStackParamList, 'About'>>();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const version = Constants.expoConfig?.version ?? '?';

  const contact = () => {
    const subject = encodeURIComponent(`One Concept App Feedback (v${version})`);
    openURL(`mailto:${FEEDBACK_EMAIL}?subject=${subject}`, `Reach us at ${FEEDBACK_EMAIL}`);
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <ScreenHeader
        eyebrow="One Concept"
        title="About"
        subtitle="A small daily learning habit, built in public."
        action={(
          <Pressable
            onPress={() => navigation.goBack()}
            style={({ pressed }) => [styles.closeButton, pressed && { opacity: 0.6 }]}
            accessibilityRole="button"
            accessibilityLabel="Close About"
          >
            <Ionicons name="close" size={scaleIcon(24)} color={colors.text} />
          </Pressable>
        )}
      />

      <View style={styles.hero}>
        <Image source={require('../../assets/icon.png')} style={styles.badge} accessibilityIgnoresInvertColors />
        <Text style={styles.appName}>{Constants.expoConfig?.name ?? 'One Concept'}</Text>
        <Text style={styles.version}>Version {version}</Text>
      </View>

      <Text style={styles.tagline}>
        One concept a day — a small, deliberate step forward in AI, software
        engineering, computer science, mathematics, and Linux.
      </Text>

      <Text style={styles.sectionTitle}>How it works</Text>
      <View style={styles.list}>
        {HOW_IT_WORKS.map((line, i) => (
          <View key={i} style={styles.item}>
            <Ionicons name="checkmark-circle" size={scaleIcon(18)} color={colors.success} style={styles.itemIcon} />
            <Text style={styles.itemText}>{line}</Text>
          </View>
        ))}
        <Pressable
          onPress={() => openURL(REVIEW_INFO_URL, REVIEW_INFO_URL)}
          style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
          accessibilityRole="link"
          accessibilityLabel="Learn how lessons are reviewed"
        >
          <Ionicons name="reader-outline" size={scaleIcon(18)} color={colors.primary} style={styles.itemIcon} />
          <Text style={styles.actionText}>How lessons are reviewed</Text>
          <Ionicons name="chevron-forward" size={scaleIcon(18)} color={colors.textMuted} />
        </Pressable>
      </View>

      <Text style={styles.sectionTitle}>Coding Moves</Text>
      <Surface style={styles.productCard}>
        <Text style={styles.productBody}>
          One Concept is built by{' '}
          <Text style={styles.productBrand}>Coding Moves</Text> — crafting focused
          learning tools and software products for developers and curious minds.
        </Text>
        <Pressable
          onPress={() => openURL(CODING_MOVES_PRODUCT_URL, CODING_MOVES_PRODUCT_URL)}
          style={({ pressed }) => [styles.productLinkRow, pressed && { opacity: 0.72 }]}
          accessibilityRole="link"
          accessibilityLabel="Explore Coding Moves products"
          accessibilityHint="Opens codingmoves.com/product in your browser"
        >
          <Ionicons name="globe-outline" size={scaleIcon(18)} color={colors.primary} style={styles.itemIcon} />
          <View style={styles.productLinkCopy}>
            <Text style={styles.actionText}>Explore Coding Moves products</Text>
            <Text style={styles.productLinkUrl}>codingmoves.com/product</Text>
          </View>
          <Ionicons name="open-outline" size={scaleIcon(18)} color={colors.textMuted} />
        </Pressable>
      </Surface>

      <Text style={styles.sectionTitle}>Feedback &amp; support</Text>
      <View style={styles.list}>
        <Pressable
          onPress={contact}
          style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Contact us by email"
        >
          <Ionicons name="mail-outline" size={scaleIcon(18)} color={colors.primary} style={styles.itemIcon} />
          <Text style={styles.actionText}>Have feedback or found a bug? Contact us</Text>
          <Ionicons name="chevron-forward" size={scaleIcon(18)} color={colors.textMuted} />
        </Pressable>
        <Pressable
          onPress={() => openURL(privacyUrl(), privacyUrl())}
          style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
          accessibilityRole="link"
          accessibilityLabel="Read the privacy policy"
        >
          <Ionicons name="shield-checkmark-outline" size={scaleIcon(18)} color={colors.primary} style={styles.itemIcon} />
          <Text style={styles.actionText}>Privacy policy</Text>
          <Ionicons name="chevron-forward" size={scaleIcon(18)} color={colors.textMuted} />
        </Pressable>
        <Pressable
          onPress={() => openURL(ISSUES_URL, ISSUES_URL)}
          style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
          accessibilityRole="link"
          accessibilityLabel="Report an issue on GitHub"
        >
          <Ionicons name="logo-github" size={scaleIcon(18)} color={colors.primary} style={styles.itemIcon} />
          <Text style={styles.actionText}>Report an issue on GitHub</Text>
          <Ionicons name="chevron-forward" size={scaleIcon(18)} color={colors.textMuted} />
        </Pressable>
      </View>

      <View style={styles.footer}>
        <Text style={styles.footerText}>
          Built with ❤️ by{' '}
          <Text style={styles.link} onPress={() => openURL(GITHUB_ORG, GITHUB_ORG)} accessibilityRole="link">
            Coding Moves
          </Text>
        </Text>
        <Text style={styles.footerSub}>
          Developed by{' '}
          <Text style={styles.link} onPress={() => openURL(PORTFOLIO_URL, PORTFOLIO_URL)} accessibilityRole="link">
            @Muawiya-contact
          </Text>
        </Text>
      </View>
    </ScrollView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    content: { padding: spacing.lg, paddingBottom: spacing.xl },
    closeButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    hero: { alignItems: 'center', gap: spacing.xs, marginTop: spacing.lg, marginBottom: spacing.lg },
    badge: {
      width: 64,
      height: 64,
      borderRadius: radius.lg,
      marginBottom: spacing.sm,
    },
    appName: { ...typography.title, fontSize: scaleFont(26), color: colors.text },
    version: { fontSize: scaleFont(13), fontWeight: '600', color: colors.textMuted },
    tagline: {
      fontSize: scaleFont(15),
      lineHeight: scaleFont(22),
      color: colors.textSecondary,
      textAlign: 'center',
      marginBottom: spacing.xl,
    },
    sectionTitle: {
      ...typography.title,
      fontSize: scaleFont(18),
      color: colors.text,
      marginBottom: spacing.md,
    },
    list: { gap: spacing.md, marginBottom: spacing.xl },
    item: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
    itemIcon: { marginTop: 1 },
    itemText: { flex: 1, fontSize: scaleFont(15), lineHeight: scaleFont(21), color: colors.textSecondary },
    actionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: spacing.md,
    },
    productCard: {
      gap: spacing.md,
      marginBottom: spacing.xl,
    },
    productBody: {
      fontSize: scaleFont(15),
      lineHeight: scaleFont(22),
      color: colors.textSecondary,
    },
    productBrand: {
      fontWeight: '700',
      color: colors.text,
    },
    productLinkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 48,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: radius.md,
      padding: spacing.md,
    },
    productLinkCopy: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    productLinkUrl: {
      fontSize: scaleFont(12),
      color: colors.textMuted,
    },
    pressed: { backgroundColor: colors.surfaceSubtle },
    actionText: { flex: 1, fontSize: scaleFont(15), fontWeight: '600', color: colors.text },
    footer: { alignItems: 'center', gap: spacing.xs, marginTop: spacing.sm },
    footerText: { fontSize: scaleFont(13), color: colors.textMuted, textAlign: 'center' },
    footerSub: { fontSize: scaleFont(12), color: colors.textMuted, textAlign: 'center' },
    link: { color: colors.primary, fontWeight: '700' },
  });
