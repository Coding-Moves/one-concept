import * as ImagePicker from 'expo-image-picker';
import { useNavigation } from '@react-navigation/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Image, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiConfigurationError, ApiError } from '../api/client';
import { ProfileAvatar, AVATAR_PRESETS, AvatarPreset } from '../components/ProfileAvatar';
import { ScreenHeader } from '../components/ScreenHeader';
import { useAuth } from '../context/AuthContext';
import { useProgress } from '../context/ProgressContext';
import { useTheme } from '../context/ThemeContext';
import { useOnline } from '../context/ConnectivityContext';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { animateLayout, triggerToggleFeedback } from '../services/feedback';
import { beginProfilePhotoPick, claimProfilePhotoPick } from '../services/profilePhotoPicker';
import { prepareProfilePhoto, ProfilePhotoPreparationError } from '../services/profilePhotoPreparation';
import { normalizeProfileName } from '../services/profileName';
import { profileKeyboardInset } from '../services/profileKeyboardInset';

function photoSaveError(error: unknown): string {
  if (error instanceof ProfilePhotoPreparationError) return error.message;
  if (error instanceof ApiConfigurationError) return 'Install the latest app update before saving a photo.';
  if (error instanceof ApiError) {
    if (error.status === 0 && error.detail === 'timeout') return 'Photo saving took too long. Please try again.';
    if (error.status === 0) return 'Could not reach the photo service. Check your connection and try again.';
    if (error.status === 400 || error.status === 422) return 'This photo could not be processed. Choose another image.';
    if (error.status === 401 || error.status === 403) return 'Your session needs attention. Sign in again, then retry your photo.';
    if (error.status === 413) return 'The photo is too large. Choose another image.';
    if (error.status === 415) return 'This photo format could not be used. Choose another image.';
    if (error.status === 429) return 'Too many photo requests. Please try again shortly.';
    if (error.status >= 500) return 'Photo saving is unavailable right now. Try again later or choose a built-in avatar.';
  }
  return 'Could not save your photo. Try again or choose another image.';
}

export function EditProfileScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const userId = useAuth().session?.user.id;
  const { progress, updateProfile, uploadAvatar, removeAvatar } = useProgress();
  const { colors } = useTheme();
  const online = useOnline();
  const reducedMotion = useReducedMotion();
  const [name, setName] = useState(progress.displayName ?? '');
  const [bio, setBio] = useState(progress.bio ?? '');
  const [photo, setPhoto] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [photoError, setPhotoError] = useState('');
  const [photoSuccess, setPhotoSuccess] = useState('');
  const [saving, setSaving] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [message, setMessage] = useState('');
  const avatarScale = useRef(new Animated.Value(1)).current;
  const nameDirty = useRef(false);
  const bioDirty = useRef(false);
  const busy = useRef(false);
  const active = useRef(true);
  const currentUserId = useRef(userId);
  const scroll = useRef<ScrollView>(null);
  const pendingKeyboardScroll = useRef(false);
  const keyboardVisible = useRef(false);
  const focusedFieldY = useRef<number | null>(null);
  const nameFieldY = useRef(0);
  const bioFieldY = useRef(0);
  currentUserId.current = userId;

  const pulseAvatar = () => {
    if (reducedMotion) return;
    avatarScale.setValue(0.9);
    Animated.spring(avatarScale, {
      toValue: 1,
      friction: 5,
      tension: 260,
      useNativeDriver: true,
    }).start();
  };

  useEffect(() => {
    if (!nameDirty.current && progress.displayName != null) setName(progress.displayName);
  }, [progress.displayName]);

  useEffect(() => {
    if (!bioDirty.current && progress.bio != null) setBio(progress.bio);
  }, [progress.bio]);

  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const shown = Keyboard.addListener('keyboardDidShow', event => {
      // Some Android windows resize for the IME; others leave this screen under
      // it. Measure the actual overlap to avoid double spacing on resize.
      if (Platform.OS === 'android') {
        keyboardVisible.current = true;
        scroll.current?.getNativeScrollRef()?.measureInWindow((_x, y, _width, height) => {
          if (!active.current || !keyboardVisible.current) return;
          const inset = profileKeyboardInset(y + height, event.endCoordinates.screenY);
          pendingKeyboardScroll.current = inset > 0;
          setKeyboardInset(inset);
          if (inset === 0 && focusedFieldY.current !== null) {
            scroll.current?.scrollTo({ y: Math.max(0, focusedFieldY.current - 72), animated: true });
          }
        });
      }
      else if (focusedFieldY.current !== null) {
        scroll.current?.scrollTo({ y: Math.max(0, focusedFieldY.current - 72), animated: true });
      }
    });
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      keyboardVisible.current = false;
      pendingKeyboardScroll.current = false;
      setKeyboardInset(0);
    });
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  useEffect(() => {
    if (!userId) return;
    let current = true;
    // Android can recreate the activity while the picker is open. A recovered
    // result is shown for confirmation only to the account that opened it.
    void ImagePicker.getPendingResultAsync().then(async result => {
      if (!result) return;
      const owned = await claimProfilePhotoPick(userId);
      if (!current || !active.current || !owned || currentUserId.current !== userId) return;
      if ('canceled' in result && !result.canceled && result.assets[0]) {
        animateLayout(reducedMotion);
        setPhoto(result.assets[0]);
        setPhotoError('');
        setPhotoSuccess('');
      } else if ('code' in result) {
        animateLayout(reducedMotion);
        setPhotoError('Could not open that photo. Please try again.');
      }
    }).catch(() => { if (current && active.current) { animateLayout(reducedMotion); setPhotoError('Could not recover that photo. Please choose it again.'); } });
    return () => { current = false; };
  }, [reducedMotion, userId]);

  const run = async (work: () => Promise<void>, success: string): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true; setSaving(true); setMessage('');
    try {
      await work();
      if (active.current) {
        animateLayout(reducedMotion);
        setMessage(success);
      }
      return true;
    } catch {
      if (active.current) {
        animateLayout(reducedMotion);
        setMessage('Could not save your profile. Check your connection and try again.');
      }
      return false;
    } finally {
      busy.current = false;
      if (active.current) setSaving(false);
    }
  };
  const save = () => void run(async () => {
    const displayName = normalizeProfileName(name);
    const normalizedBio = bio.trim().replace(/\s+/g, ' ');
    if (normalizedBio.length > 160) throw new Error('bio too long');
    await updateProfile({ displayName, bio: normalizedBio });
    nameDirty.current = false;
    bioDirty.current = false;
    setName(displayName); setBio(normalizedBio);
    triggerToggleFeedback(reducedMotion);
  }, 'Profile saved.');

  const pick = async (camera: boolean) => {
    if (busy.current || !userId) return;
    try {
      if (camera) {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          Alert.alert('Camera permission needed', 'Allow camera access in your phone settings to take a profile photo.');
          return;
        }
      }
      await beginProfilePhotoPick(userId);
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'], allowsEditing: false, quality: 0.85, base64: true,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      };
      const result = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const owned = await claimProfilePhotoPick(userId);
      if (!owned || !active.current || currentUserId.current !== userId || result.canceled || !result.assets[0]) return;
      animateLayout(reducedMotion);
      setPhoto(result.assets[0]);
      setPhotoError('');
      setPhotoSuccess('');
      setMessage('');
    } catch {
      await claimProfilePhotoPick(userId).catch(() => {});
      if (active.current) { animateLayout(reducedMotion); setPhotoSuccess(''); setPhotoError('Could not open that photo. Please try again.'); }
    }
  };

  const savePhoto = async () => {
    if (!photo || busy.current) return;
    busy.current = true; setSaving(true); setSavingPhoto(true); setPhotoError(''); setPhotoSuccess(''); setMessage('');
    try {
      await uploadAvatar(await prepareProfilePhoto(photo));
      if (active.current) {
        animateLayout(reducedMotion);
        setPhoto(null);
        setPhotoSuccess('Profile photo saved.');
        pulseAvatar();
        triggerToggleFeedback(reducedMotion);
      }
    } catch (error) {
      if (active.current) {
        animateLayout(reducedMotion);
        setPhotoError(photoSaveError(error));
      }
    } finally {
      busy.current = false;
      if (active.current) { setSaving(false); setSavingPhoto(false); }
    }
  };

  const choosePreset = async (id: AvatarPreset) => {
    triggerToggleFeedback(reducedMotion);
    if (await run(() => updateProfile({ avatarPreset: id }), '') && active.current) {
      animateLayout(reducedMotion);
      setPhoto(null);
      setPhotoSuccess('Avatar saved.');
      pulseAvatar();
    }
  };
  const remove = async () => {
    if (await run(removeAvatar, '') && active.current) {
      animateLayout(reducedMotion);
      setPhoto(null);
      setPhotoSuccess('Profile photo removed.');
      pulseAvatar();
    }
  };

  const focusField = (y: number) => {
    focusedFieldY.current = y;
    // If the keyboard is already open while moving between fields, there is
    // no second keyboardDidShow event to bring the new input into view.
    setTimeout(() => {
      if (focusedFieldY.current === y) scroll.current?.scrollTo({ y: Math.max(0, y - 72), animated: true });
    }, 80);
  };

  const scrollFocusedField = () => {
    if (focusedFieldY.current !== null) {
      scroll.current?.scrollTo({ y: Math.max(0, focusedFieldY.current - 72), animated: true });
    }
  };

  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === 'android' ? 'none' : 'on-drag'} onContentSizeChange={() => {
      if (pendingKeyboardScroll.current && keyboardInset > 0) {
        pendingKeyboardScroll.current = false;
        scrollFocusedField();
      }
    }} style={{ flex: 1 }} contentContainerStyle={{ padding: 24, paddingBottom: 24 + insets.bottom + keyboardInset, gap: 18 }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => navigation.goBack()} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.primary }}>← Back</Text></Pressable>
    <ScreenHeader title="Edit profile" subtitle="Your sign-in email stays private. Choose what feels like you." />
    <View style={{ alignItems: 'center', gap: 10 }}>
      {!photo ? (
        <Animated.View style={{ transform: [{ scale: avatarScale }] }}>
          <ProfileAvatar avatarRef={progress.avatarRef} avatarUrl={progress.avatarUrl} size={104} />
        </Animated.View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
        <Pressable accessibilityRole="button" onPress={() => void pick(false)} disabled={saving} style={{ padding: 12, borderRadius: 14, backgroundColor: colors.primary, opacity: saving ? 0.5 : 1 }}><Text style={{ color: colors.onPrimary, fontWeight: '700' }}>Choose photo</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={() => void pick(true)} disabled={saving} style={{ padding: 12, borderRadius: 14, backgroundColor: colors.surface, opacity: saving ? 0.5 : 1 }}><Text style={{ color: colors.primary, fontWeight: '700' }}>Take photo</Text></Pressable>
      </View>
      {progress.avatarRef && !photo ? <Pressable accessibilityRole="button" onPress={() => void remove()} disabled={saving}><Text style={{ color: colors.textSecondary }}>Remove avatar</Text></Pressable> : null}
      {photoSuccess ? <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{photoSuccess}</Text> : null}
    </View>
    {photo ? <View style={{ alignItems: 'center', gap: 12, padding: 16, borderRadius: 20, backgroundColor: colors.surface }}>
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 18, fontWeight: '700' }}>Preview your photo</Text>
      <Image accessibilityLabel="Selected profile photo preview" source={{ uri: photo.uri }} resizeMode="cover" style={{ width: 180, height: 180, borderRadius: 90 }} />
      <Text style={{ color: colors.textSecondary, textAlign: 'center' }}>The centered area shown here will be your profile photo.</Text>
      <Pressable accessibilityRole="button" disabled={saving} onPress={() => void savePhoto()} style={{ minHeight: 52, alignSelf: 'stretch', justifyContent: 'center', borderRadius: 16, backgroundColor: colors.primary, opacity: saving ? 0.55 : 1 }}>
        <Text style={{ color: colors.onPrimary, textAlign: 'center', fontWeight: '700' }}>{savingPhoto ? 'Saving photo…' : 'Save photo'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={saving} onPress={() => void pick(false)} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.primary }}>Choose another photo</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={saving} onPress={() => { animateLayout(reducedMotion); setPhoto(null); setPhotoError(''); }} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.primary }}>Cancel photo change</Text></Pressable>
      {savingPhoto ? <ActivityIndicator color={colors.primary} accessibilityLabel="Saving photo" /> : null}
      {photoError ? <Text accessibilityLiveRegion="polite" style={{ color: colors.danger, textAlign: 'center' }}>{photoError}</Text> : null}
    </View> : photoError ? <Text accessibilityLiveRegion="polite" style={{ color: colors.danger, textAlign: 'center' }}>{photoError}</Text> : null}
    <Text style={{ color: colors.text, fontWeight: '700' }}>Or choose an avatar</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {AVATAR_PRESETS.map(([id]) => {
        const selected = !photo && progress.avatarRef === `preset:${id}`;
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={`Use ${id} avatar`}
            accessibilityState={{ selected }}
            disabled={saving}
            onPress={() => void choosePreset(id as AvatarPreset)}
            style={({ pressed }) => ({
              padding: 3,
              borderRadius: 32,
              borderWidth: 2,
              borderColor: selected ? colors.primary : 'transparent',
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <ProfileAvatar avatarRef={`preset:${id}`} size={54} />
          </Pressable>
        );
      })}
    </View>
    <Text style={{ color: colors.text }}>Preferred name</Text>
    <TextInput accessibilityLabel="Preferred name" value={name} onChangeText={value => { nameDirty.current = true; setName(value); }} onLayout={event => { nameFieldY.current = event.nativeEvent.layout.y; }} onFocus={() => focusField(nameFieldY.current)} onBlur={() => { focusedFieldY.current = null; }} editable={!saving} autoCapitalize="words" style={{ color: colors.text, backgroundColor: colors.surface, borderRadius: 16, padding: 16, fontSize: 18, minHeight: 52 }} />
    <Text style={{ color: colors.text }}>Short bio <Text style={{ color: colors.textMuted }}>({bio.length}/160)</Text></Text>
    <TextInput accessibilityLabel="Short bio" value={bio} onChangeText={value => { bioDirty.current = true; setBio(value); }} onLayout={event => { bioFieldY.current = event.nativeEvent.layout.y; }} onFocus={() => focusField(bioFieldY.current)} onBlur={() => { focusedFieldY.current = null; }} editable={!saving} maxLength={160} multiline style={{ color: colors.text, backgroundColor: colors.surface, borderRadius: 16, padding: 16, minHeight: 84, textAlignVertical: 'top' }} placeholder="What are you learning?" placeholderTextColor={colors.textMuted} />
    {!online && <Text style={{ color: colors.textMuted }}>Connect to save your profile.</Text>}
    <Pressable accessibilityRole="button" disabled={saving || !online} onPress={save} style={{ minHeight: 52, justifyContent: 'center', borderRadius: 16, backgroundColor: colors.primary, opacity: saving || !online ? 0.55 : 1 }}><Text style={{ color: colors.onPrimary, textAlign: 'center', fontWeight: '700' }}>{saving ? 'Saving…' : 'Save profile'}</Text></Pressable>
    {message ? <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{message}</Text> : null}
    </ScrollView>
  </KeyboardAvoidingView>;
}
