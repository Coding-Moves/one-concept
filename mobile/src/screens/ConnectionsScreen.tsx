import { Ionicons } from '@expo/vector-icons';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { ComponentProps, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { ScreenHeader } from '../components/ScreenHeader';
import { SkeletonBlock } from '../components/Skeleton';
import { useAuth } from '../context/AuthContext';
import { useOnline } from '../context/ConnectivityContext';
import { useTheme } from '../context/ThemeContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { animateLayout } from '../services/feedback';
import { openPublicProfile } from '../services/publicProfileNavigation';
import { publicProfileUrl } from '../services/profileSharing';
import {
  blockRelationship,
  disconnectProfile,
  onRelationshipsChanged,
  relationshipError,
  relationshipList,
  RelationshipEntry,
} from '../services/relationships';
import { radius } from '../theme';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** The list remounts for each signed-in account and after backgrounding. */
export function ConnectionsScreen() {
  const { session } = useAuth();
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);
  return session && focused && foreground ? <AccountConnections key={session.user.id} userId={session.user.id} /> : null;
}

type ConfirmAction = { id: string; displayName: string; kind: 'remove' | 'block' };

function AccountConnections({ userId }: { userId: string }) {
  const navigation = useNavigation<any>();
  const { colors } = useTheme();
  const online = useOnline();
  const reducedMotion = useReducedMotion();
  const [items, setItems] = useState<RelationshipEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [showLink, setShowLink] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const active = useRef(true);
  const revision = useRef(0);

  const reload = async (more = false) => {
    const run = ++revision.current;
    setBusy(true);
    setMessage('');
    setConfirm(null);
    try {
      const page = await relationshipList(userId, more ? cursor ?? undefined : undefined);
      if (!active.current || run !== revision.current) return;
      animateLayout(reducedMotion);
      setItems(old => more ? [...old, ...page.items.filter(item => !old.some(previous => previous.id === item.id))] : page.items);
      setCursor(page.next_cursor);
      setLoaded(true);
    } catch (error) {
      if (active.current && run === revision.current) setMessage(relationshipError(error));
    } finally {
      if (active.current && run === revision.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    void reload();
    const unsubscribe = onRelationshipsChanged(() => void reload());
    return () => { active.current = false; revision.current++; unsubscribe(); };
  }, []);

  const changeConnection = async (choice: ConfirmAction) => {
    if (busy || !online) return;
    setBusy(true);
    setMessage('');
    try {
      if (choice.kind === 'block') await blockRelationship(userId, choice.id);
      else await disconnectProfile(userId, choice.id);
      if (!active.current) return;
      animateLayout(reducedMotion);
      setMenu(null);
      setConfirm(null);
      await reload();
      if (active.current) setMessage(choice.kind === 'block' ? 'Learner blocked.' : 'Connection removed.');
    } catch (error) {
      if (active.current) {
        setConfirm(null);
        setMessage(relationshipError(error));
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };

  const openLink = () => {
    if (!openPublicProfile(link.trim())) setMessage('Paste a valid One Concept profile link.');
    else {
      animateLayout(reducedMotion);
      setMessage('');
      setShowLink(false);
      setLink('');
    }
  };

  const button = (label: string, action: () => void, primary = false, disabled = busy || !online, icon?: IconName) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => ({
        minHeight: 48,
        flexDirection: 'row',
        gap: 8,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 14,
        borderRadius: 14,
        backgroundColor: primary ? colors.primary : colors.surfaceSubtle,
        opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      {icon ? <Ionicons name={icon} size={18} color={primary ? colors.onPrimary : colors.primary} accessible={false} /> : null}
      <Text style={{ color: primary ? colors.onPrimary : colors.primary, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );

  const destructiveButton = (label: string, icon: IconName, action: () => void, disabled = busy || !online) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => ({
        minHeight: 48,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 14,
        borderRadius: 12,
        backgroundColor: colors.dangerSurface,
        borderWidth: 1,
        borderColor: colors.dangerBorder,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <Ionicons name={icon} size={18} color={colors.danger} accessible={false} />
      <Text style={{ color: colors.danger, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ padding: 24, gap: 20 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => navigation.goBack()} style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ color: colors.primary }}>← Back</Text>
        </Pressable>
        <ScreenHeader title="Connections" subtitle="People you choose to keep up with." />
        <View style={{ gap: 12, padding: 18, borderRadius: 20, backgroundColor: colors.surface }}>
          <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 19, fontWeight: '700' }}>Find a friend</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <View style={{ flexGrow: 1, flexBasis: 125 }}>{button('Scan profile QR', () => navigation.navigate('ScanProfile'), true, busy, 'qr-code-outline')}</View>
            <View style={{ flexGrow: 1, flexBasis: 125 }}>{button('Open shared link', () => { animateLayout(reducedMotion); setShowLink(value => !value); setMessage(''); }, false, busy, 'link-outline')}</View>
          </View>
          {showLink ? (
            <View style={{ gap: 10 }}>
              <TextInput
                accessibilityLabel="Shared profile link"
                placeholder="Paste your friend's profile link"
                placeholderTextColor={colors.textMuted}
                value={link}
                onChangeText={setLink}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={openLink}
                style={{ minHeight: 50, padding: 14, borderRadius: 14, color: colors.text, backgroundColor: colors.surfaceSubtle }}
              />
              {button('Open profile link', openLink)}
            </View>
          ) : null}
          <Text style={{ color: colors.textSecondary, lineHeight: 19 }}>Connecting adds someone to your list. It does not notify them.</Text>
        </View>
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 20, fontWeight: '700' }}>Your connections</Text>
          {items.length > 0 ? <Text style={{ color: colors.textSecondary }}>{items.length} {items.length === 1 ? 'learner' : 'learners'}</Text> : null}
        </View>
        {!online ? <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>Connect to load or change your connections.</Text> : null}
        {busy && !items.length ? (
          <View style={{ gap: 12 }} accessibilityLiveRegion="polite" accessibilityLabel="Loading connections">
            <SkeletonBlock style={{ height: 124, borderRadius: radius.lg }} />
            <SkeletonBlock style={{ height: 124, borderRadius: radius.lg }} />
          </View>
        ) : null}
        {!busy && loaded && !items.length ? (
          <View style={{ padding: 20, borderRadius: 20, backgroundColor: colors.surface, gap: 8 }}>
            <Ionicons name="people-outline" size={30} color={colors.primary} />
            <Text style={{ color: colors.text, fontWeight: '700', fontSize: 17 }}>No connections yet</Text>
            <Text style={{ color: colors.textSecondary, lineHeight: 20 }}>Scan a friend's QR code or open their profile link to connect.</Text>
          </View>
        ) : null}
        {items.map(item => (
          <View key={item.id} style={{ padding: 16, borderRadius: 20, backgroundColor: colors.surface, gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <ProfileAvatar avatarRef={item.avatar_ref} avatarUrl={item.avatar_url} size={48} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontSize: 18, fontWeight: '700' }}>{item.display_name}</Text>
                {!item.public_path ? <Text style={{ color: colors.textSecondary }}>Profile is private</Text> : null}
              </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {item.public_path ? <View style={{ flexGrow: 1, flexBasis: 145 }}>{button('View profile', () => openPublicProfile(publicProfileUrl(item.public_path!)), true)}</View> : null}
              <View style={{ flexGrow: 1, flexBasis: 110 }}>
                {button(
                  menu === item.id ? 'Hide options' : 'More options',
                  () => { animateLayout(reducedMotion); setMenu(menu === item.id ? null : item.id); setConfirm(null); },
                  false,
                  busy,
                  menu === item.id ? 'chevron-up-outline' : 'ellipsis-horizontal'
                )}
              </View>
            </View>
            {menu === item.id ? (
              <View style={{
                gap: 10,
                padding: 12,
                borderRadius: 16,
                backgroundColor: colors.dangerSurface,
                borderWidth: 1,
                borderColor: colors.dangerBorder,
              }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="shield-outline" size={15} color={colors.danger} accessible={false} />
                  <Text style={{ color: colors.danger, fontSize: 12, fontWeight: '700', letterSpacing: 0.7, textTransform: 'uppercase' }}>
                    Moderation &amp; safety
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  <View style={{ flexGrow: 1, flexBasis: 130 }}>
                    {destructiveButton('Remove Connection', 'person-remove-outline', () => setConfirm({ id: item.id, displayName: item.display_name, kind: 'remove' }), busy)}
                  </View>
                  <View style={{ flexGrow: 1, flexBasis: 130 }}>
                    {destructiveButton('Block Learner', 'ban-outline', () => setConfirm({ id: item.id, displayName: item.display_name, kind: 'block' }), busy)}
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        ))}
        {cursor ? button('Load more', () => void reload(true)) : null}
        {message ? (
          <View accessibilityLiveRegion="polite" style={{ gap: 8, padding: 14, borderRadius: 14, backgroundColor: colors.surface }}>
            <Text style={{ color: colors.text }}>{message}</Text>
            {message.startsWith('Could not') ? button('Try again', () => void reload(), false, !online) : null}
          </View>
        ) : null}
      </ScrollView>

      <Modal
        visible={Boolean(confirm)}
        transparent
        animationType="fade"
        onRequestClose={() => { if (!busy) setConfirm(null); }}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(10, 12, 20, 0.65)', justifyContent: 'center', padding: 24 }}>
          <View
            accessibilityViewIsModal
            style={{
              backgroundColor: colors.surface,
              borderRadius: 24,
              padding: 20,
              gap: 14,
              borderWidth: 1,
              borderColor: colors.dangerBorder,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons
                name={confirm?.kind === 'block' ? 'ban-outline' : 'person-remove-outline'}
                size={24}
                color={colors.danger}
                accessible={false}
              />
              <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 19, fontWeight: '700', flexShrink: 1 }}>
                {confirm?.kind === 'block' ? 'Block this learner?' : 'Remove this connection?'}
              </Text>
            </View>
            <Text style={{ color: colors.textSecondary, fontSize: 14, lineHeight: 21 }}>
              {confirm?.kind === 'block'
                ? `Block ${confirm.displayName}? You will both disappear from each other’s connection lists, and they will not be able to reconnect.`
                : `Remove ${confirm?.displayName ?? 'this learner'} from your connections list? You can always connect again later via their public link.`}
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                disabled={busy}
                onPress={() => setConfirm(null)}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 16,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: colors.border,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: busy ? 0.5 : pressed ? 0.75 : 1,
                })}
              >
                <Text style={{ color: colors.text, fontWeight: '600' }}>Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={confirm?.kind === 'block' ? 'Confirm block' : 'Confirm remove connection'}
                accessibilityState={{ disabled: busy || !online, busy }}
                disabled={busy || !online}
                onPress={() => { if (confirm) void changeConnection(confirm); }}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 16,
                  borderRadius: 14,
                  backgroundColor: colors.dangerButton,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  opacity: busy || !online ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                {busy ? <ActivityIndicator size="small" color={colors.onDanger} /> : null}
                <Text style={{ color: colors.onDanger, fontWeight: '700' }}>
                  {confirm?.kind === 'block' ? 'Block Learner' : 'Remove Connection'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}
