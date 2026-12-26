import { Ionicons } from '@expo/vector-icons';
import { ComponentProps, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, Text, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { animateLayout } from '../services/feedback';
import {
  blockProfileConnection,
  connectProfile,
  disconnectProfile,
  relationshipError,
  relationshipsChanged,
  relationshipStatus,
  RelationshipStatus,
} from '../services/relationships';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** Directed Connect actions for a public profile. A tap never creates a reciprocal relationship. */
export function RelationshipControls({ token }: { token: string }) {
  const { session } = useAuth();
  return <AccountRelationshipControls key={`${session?.user.id ?? 'anonymous'}:${token}`} userId={session?.user.id} token={token} />;
}

function AccountRelationshipControls({ token, userId }: { token: string; userId?: string }) {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const [status, setStatus] = useState<RelationshipStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<'remove' | 'block' | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const active = useRef(true);

  const load = async () => {
    if (!userId) return;
    setBusy(true);
    setMessage('');
    try {
      if (active.current) setStatus(await relationshipStatus(userId, token));
    } catch (error) {
      if (active.current) setMessage(relationshipError(error));
    } finally {
      if (active.current) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; };
  }, [token, userId]);

  const run = async (action: 'connect' | 'remove' | 'block') => {
    if (!userId || busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'connect') await connectProfile(userId, token);
      if (action === 'remove' && status?.relationship_id) await disconnectProfile(userId, status.relationship_id);
      if (action === 'block') await blockProfileConnection(userId, token);
      relationshipsChanged();
      if (!active.current) return;
      animateLayout(reducedMotion);
      setConfirm(null);
      setShowOptions(false);
      if (action === 'block') {
        setStatus({ state: 'unavailable', relationship_id: null });
        setMessage('Learner blocked. This profile cannot connect with you.');
      } else {
        await load();
        setMessage(action === 'connect' ? 'Connected. This learner is now in your list.' : 'Connection removed.');
      }
    } catch (error) {
      if (active.current) {
        setConfirm(null);
        setMessage(relationshipError(error));
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };

  const primaryButton = (label: string, action: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={action}
      style={({ pressed }) => ({
        minHeight: 48,
        justifyContent: 'center',
        paddingHorizontal: 16,
        borderRadius: 14,
        backgroundColor: colors.primary,
        opacity: busy ? 0.55 : pressed ? 0.75 : 1,
      })}
    >
      <Text style={{ color: colors.onPrimary, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );

  const destructiveButton = (label: string, icon: IconName, action: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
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
        opacity: busy ? 0.55 : pressed ? 0.75 : 1,
      })}
    >
      <Ionicons name={icon} size={18} color={colors.danger} accessible={false} />
      <Text style={{ color: colors.danger, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );

  if (!userId) return <Text style={{ color: colors.textSecondary }}>Sign in to connect with this learner.</Text>;
  if (status?.state === 'self') return <Text style={{ color: colors.textSecondary }}>This is your profile.</Text>;
  if (status?.state === 'unavailable') return <Text style={{ color: colors.textSecondary }}>This profile is unavailable.</Text>;

  return (
    <View style={{ gap: 10 }}>
      {status?.state === 'available' ? (
        <>
          {primaryButton('Connect', () => void run('connect'))}
          <Text style={{ color: colors.textSecondary }}>Add this learner to your Connections list.</Text>
        </>
      ) : null}
      {status?.state === 'connected' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ionicons name="checkmark-circle" size={18} color={colors.success} accessible={false} />
          <Text style={{ color: colors.success, fontWeight: '700' }}>Connected</Text>
        </View>
      ) : null}
      {status ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showOptions }}
          onPress={() => { animateLayout(reducedMotion); setShowOptions(value => !value); setConfirm(null); }}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
        >
          <Ionicons name={showOptions ? 'chevron-up-outline' : 'ellipsis-horizontal'} size={18} color={colors.primary} accessible={false} />
          <Text style={{ color: colors.primary, fontWeight: '600' }}>{showOptions ? 'Hide options' : 'More options'}</Text>
        </Pressable>
      ) : null}
      {status && showOptions ? (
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
          {status.state === 'connected' ? destructiveButton('Remove Connection', 'person-remove-outline', () => setConfirm('remove')) : null}
          {destructiveButton('Block Learner', 'ban-outline', () => setConfirm('block'))}
        </View>
      ) : null}
      {message ? <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{message}</Text> : null}
      {busy ? <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>Updating connection…</Text> : null}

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
                ? 'Block this learner? Both connection lists will be cleared, and they will not be able to reconnect.'
                : 'Remove this learner from your connections list? You can connect again later via their public link.'}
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
