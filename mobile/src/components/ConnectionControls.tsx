import { Ionicons } from '@expo/vector-icons';
import { ComponentProps, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, Text, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import {
  actOnConnection,
  blockProfile,
  connectionError,
  connectionStatus,
  ConnectionStatus,
  requestConnection,
  connectionsChanged,
} from '../services/connections';

type IconName = ComponentProps<typeof Ionicons>['name'];

export function ConnectionControls({ token }: { token: string }) {
  const { session } = useAuth();
  return <AccountControls key={`${session?.user.id ?? 'anonymous'}:${token}`} token={token} userId={session?.user.id} />;
}

function AccountControls({ token, userId }: { token: string; userId?: string }) {
  const { colors } = useTheme();
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<'remove' | 'block' | null>(null);
  const active = useRef(true);
  const pending = useRef(false);

  const load = async () => {
    if (!userId || pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await connectionStatus(userId, token);
      if (active.current) setStatus(result);
    } catch (error) {
      if (active.current) setMessage(connectionError(error));
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; };
  }, []);

  const run = async (action: 'request' | 'accept' | 'decline' | 'cancel' | 'remove' | 'block') => {
    if (!userId || pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'request') await requestConnection(userId, token);
      else if (action === 'block' && !status?.id) await blockProfile(userId, token);
      else if (status?.id) await actOnConnection(userId, status.id, action);
      connectionsChanged();
      if (!active.current) return;
      setConfirm(null);
      const current = await connectionStatus(userId, token);
      if (active.current) {
        setStatus(current);
        setMessage(
          action === 'request'
            ? 'Request sent. They decide whether to accept.'
            : action === 'block'
              ? 'Blocked. You can manage blocked learners in Connections.'
              : action === 'remove'
                ? 'Connection removed.'
                : 'Connection updated.'
        );
      }
    } catch (error) {
      if (active.current) {
        setConfirm(null);
        setMessage(connectionError(error));
      }
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };

  const button = (label: string, fn: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      disabled={busy}
      accessibilityState={{ disabled: busy }}
      onPress={fn}
      style={({ pressed }) => ({
        padding: 14,
        minHeight: 48,
        borderRadius: 14,
        backgroundColor: colors.surfaceSubtle,
        opacity: busy ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      <Text style={{ color: colors.primary, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );

  const destructiveButton = (label: string, icon: IconName, fn: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={busy}
      accessibilityState={{ disabled: busy }}
      onPress={fn}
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
        opacity: busy ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <Ionicons name={icon} size={18} color={colors.danger} accessible={false} />
      <Text style={{ color: colors.danger, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );

  if (!userId) {
    return <Text style={{ color: colors.textSecondary }}>Sign in to One Concept, then open this link again to request a connection.</Text>;
  }

  const showModeration = Boolean(status && !['self', 'unavailable'].includes(status.state));

  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontWeight: '700', fontSize: 20 }}>Connections</Text>
      {status?.state === 'available' ? (
        <>
          <Text style={{ color: colors.textSecondary }}>Sending a request shares only your currently public profile details with this learner. They must accept before you connect.</Text>
          {button('Send connection request', () => void run('request'))}
        </>
      ) : null}
      {status?.state === 'incoming' ? (
        <>
          <Text style={{ color: colors.text }}>This learner would like to connect.</Text>
          {button('Accept request', () => void run('accept'))}
          {button('Decline request', () => void run('decline'))}
        </>
      ) : null}
      {status?.state === 'outgoing' ? (
        <>
          <Text style={{ color: colors.text }}>Request pending</Text>
          {button('Cancel request', () => void run('cancel'))}
        </>
      ) : null}
      {status?.state === 'accepted' ? <Text style={{ color: colors.success, fontWeight: '700' }}>You are connected</Text> : null}
      {status?.state === 'self' ? <Text style={{ color: colors.textSecondary }}>This is your profile.</Text> : null}
      {status?.state === 'cooldown' ? <Text style={{ color: colors.textSecondary }}>A previous request ended. You can try again in about {Math.max(1, Math.ceil((status.retry_after ?? 0) / 86400))} days.</Text> : null}
      {status?.state === 'unavailable' ? <Text style={{ color: colors.textSecondary }}>Requests are unavailable. Your public sharing must be enabled, and the other learner must accept new requests.</Text> : null}
      {showModeration ? (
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
          {status?.state === 'accepted' ? destructiveButton('Remove Connection', 'person-remove-outline', () => setConfirm('remove')) : null}
          {destructiveButton('Block Learner', 'ban-outline', () => setConfirm('block'))}
        </View>
      ) : null}
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{message}</Text> : null}
      {busy ? <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>Please wait…</Text> : null}
      {button('Reload connection status', () => void load())}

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
                name={confirm === 'block' ? 'ban-outline' : 'person-remove-outline'}
                size={24}
                color={colors.danger}
                accessible={false}
              />
              <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 19, fontWeight: '700', flexShrink: 1 }}>
                {confirm === 'block' ? 'Block this learner?' : 'Remove this connection?'}
              </Text>
            </View>
            <Text style={{ color: colors.textSecondary, fontSize: 14, lineHeight: 21 }}>
              {confirm === 'block'
                ? 'Block this learner? Requests and any existing connection will be removed. Public links remain public until sharing is turned off.'
                : 'Remove this connection? A new request requires a seven-day wait.'}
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
                accessibilityLabel={confirm === 'block' ? 'Confirm block' : 'Confirm remove connection'}
                accessibilityState={{ disabled: busy, busy }}
                disabled={busy}
                onPress={() => { if (confirm) void run(confirm); }}
                style={({ pressed }) => ({
                  minHeight: 48,
                  paddingHorizontal: 16,
                  borderRadius: 14,
                  backgroundColor: colors.dangerButton,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  opacity: busy ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                {busy ? <ActivityIndicator size="small" color={colors.onDanger} /> : null}
                <Text style={{ color: colors.onDanger, fontWeight: '700' }}>
                  {confirm === 'block' ? 'Block Learner' : 'Remove Connection'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
