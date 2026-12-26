import { Ionicons } from '@expo/vector-icons';
import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  useNavigationContainerRef,
  Theme,
} from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SpaceGrotesk_700Bold, useFonts } from '@expo-google-fonts/space-grotesk';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { ComponentProps, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AchievementCelebration } from './src/components/AchievementCelebration';
import { AppRecoveryBoundary } from './src/components/AppRecoveryBoundary';
import { ConfigurationState } from './src/components/ConfigurationState';
import { LaunchAnimation } from './src/components/LaunchAnimation';
import { OfflineBanner } from './src/components/OfflineBanner';
import { SyncStatusBanner } from './src/components/SyncStatusBanner';
import { StagingBanner } from './src/components/StagingBanner';
import { WhatsNewCard } from './src/components/WhatsNewCard';
import { AchievementsProvider } from './src/context/AchievementsContext';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { ConnectivityProvider, useOnline } from './src/context/ConnectivityContext';
import { ProgressProvider } from './src/context/ProgressContext';
import { ThemeProvider, useTheme } from './src/context/ThemeContext';
import { useWhatsNew } from './src/hooks/useWhatsNew';
import { AuthScreen } from './src/screens/AuthScreen';
import { HistoryScreen } from './src/screens/HistoryScreen';
import { AchievementsScreen } from './src/screens/AchievementsScreen';
import { AnalyticsScreen } from './src/screens/AnalyticsScreen';
import { AboutScreen } from './src/screens/AboutScreen';
import { ConceptDetailScreen } from './src/screens/ConceptDetailScreen';
import { PersonalizationScreen } from './src/screens/PersonalizationScreen';
import { ConnectionsScreen } from './src/screens/ConnectionsScreen';
import { ProfileQrScannerScreen } from './src/screens/ProfileQrScannerScreen';
import { WeeklyQuizNotificationNavigator } from './src/components/WeeklyQuizNotificationNavigator';
import { PublicProfileLink } from './src/components/PublicProfileLink';
import { ProfileSharingScreen } from './src/screens/ProfileSharingScreen';
import { EditProfileScreen } from './src/screens/EditProfileScreen';
import { ProfileScreen, ProfileStackParamList } from './src/screens/ProfileScreen';
import { SavedScreen } from './src/screens/SavedScreen';
import { StatsScreen } from './src/screens/StatsScreen';
import { SubtopicQuizScreen } from './src/screens/SubtopicQuizScreen';
import { SubtopicQuizzesScreen } from './src/screens/SubtopicQuizzesScreen';
import { TodayScreen } from './src/screens/TodayScreen';
import { WeeklyQuizScreen } from './src/screens/WeeklyQuizScreen';
import { RootStackParamList } from './src/navigation';
import { isApiConfigured } from './src/api/client';
import { isSupabaseConfigured } from './src/lib/supabase';

// Hold the native splash up until we're ready to paint, instead of hiding it
// automatically and flashing a blank screen while the font loads (issue #93).
// Best-effort: if it's already hidden, ignore the error.
SplashScreen.preventAutoHideAsync().catch(() => {});

const Tab = createBottomTabNavigator();
const ProfileStack = createNativeStackNavigator<ProfileStackParamList>();
const RootStack = createNativeStackNavigator<RootStackParamList>();

function ProfileStackScreen() {
  return (
    <ProfileStack.Navigator screenOptions={{ headerShown: false }}>
      <ProfileStack.Screen name="ProfileHome" component={ProfileScreen} />
      <ProfileStack.Screen name="EditProfile" component={EditProfileScreen} />
      <ProfileStack.Screen name="ProfileSharing" component={ProfileSharingScreen} />
      <ProfileStack.Screen name="Connections" component={ConnectionsScreen} />
      <ProfileStack.Screen name="ScanProfile" component={ProfileQrScannerScreen} />
      <ProfileStack.Screen
        name="Personalization"
        component={PersonalizationScreen}
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <ProfileStack.Screen name="Achievements" component={AchievementsScreen} />
      <ProfileStack.Screen name="Analytics" component={AnalyticsScreen} />
      <ProfileStack.Screen name="SubtopicQuizzes" component={SubtopicQuizzesScreen} />
      <ProfileStack.Screen name="SubtopicQuiz" component={SubtopicQuizScreen} />
      <ProfileStack.Screen name="Saved" component={SavedScreen} />
      <ProfileStack.Screen
        name="About"
        component={AboutScreen}
        options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
      />
    </ProfileStack.Navigator>
  );
}

type IoniconName = ComponentProps<typeof Ionicons>['name'];

function tabIcon(focusedName: IoniconName, name: IoniconName) {
  return ({ focused, color, size }: { focused: boolean; color: string; size: number }) => (
    <Ionicons name={focused ? focusedName : name} size={size} color={color} />
  );
}

function ThemedApp({ launching }: { launching: boolean }) {
  const { colors, mode } = useTheme();
  const { loading, session } = useAuth();
  const navigationRef = useNavigationContainerRef<RootStackParamList>();
  const [readyAccount, setReadyAccount] = useState<string | null>(null);
  useEffect(() => { if (loading || !session) setReadyAccount(null); }, [loading, session?.user.id]);
  const openWeeklyQuiz = useCallback((notificationRequestId: string) => {
    if (navigationRef.isReady()) navigationRef.navigate('Tabs', { screen: 'Quiz', params: { notificationRequestId } });
  }, [navigationRef]);
  const whatsNew = useWhatsNew();
  const online = useOnline();

  if (loading) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.background,
        }}
      >
        <ActivityIndicator size="large" color={colors.primary} />
        <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      </View>
    );
  }

  if (!session) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.background }}>
        <StagingBanner />
        {!online && <OfflineBanner insetTop={false} />}
        <AuthScreen />
        <PublicProfileLink paused={launching} />
        <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      </SafeAreaView>
    );
  }

  const base = mode === 'dark' ? DarkTheme : DefaultTheme;
  const navigationTheme: Theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.primary,
      background: colors.background,
      card: colors.surface,
      text: colors.text,
      border: 'transparent',
    },
  };

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.background }}>
      <StagingBanner />
      {!online && <OfflineBanner insetTop={false} />}
      <SyncStatusBanner />
      <PublicProfileLink paused={launching} />
      <View style={{ flex: 1 }}>
        <AppRecoveryBoundary key={session.user.id} dark={mode === 'dark'}>
          <NavigationContainer key={session.user.id} ref={navigationRef} onReady={() => setReadyAccount(session.user.id)} theme={navigationTheme}>
            <WeeklyQuizNotificationNavigator ready={readyAccount === session.user.id} onOpen={openWeeklyQuiz} />
            <RootStack.Navigator screenOptions={{ headerShown: false }}>
              <RootStack.Screen name="Tabs" component={Tabs} />
              <RootStack.Screen
                name="ConceptDetail"
                component={ConceptDetailScreen}
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
            </RootStack.Navigator>
          </NavigationContainer>
        </AppRecoveryBoundary>
      </View>
      <AchievementCelebration paused={launching || Boolean(whatsNew.entry)} />
      {!launching && whatsNew.entry && (
        <WhatsNewCard entry={whatsNew.entry} onDismiss={whatsNew.dismiss} />
      )}
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
    </SafeAreaView>
  );
}

/** The bottom tabs — nested under the root stack so a concept-detail modal can
 *  be presented above them from any tab. */
function Tabs() {
  const { colors } = useTheme();
  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopWidth: 0,
        },
        tabBarLabelStyle: { fontWeight: '600' },
      }}
    >
      <Tab.Screen
        name="Today"
        component={TodayScreen}
        options={{ tabBarIcon: tabIcon('sunny', 'sunny-outline') }}
      />
      <Tab.Screen
        name="History"
        component={HistoryScreen}
        options={{ tabBarIcon: tabIcon('library', 'library-outline') }}
      />
      <Tab.Screen
        name="Quiz"
        component={WeeklyQuizScreen}
        options={{ tabBarIcon: tabIcon('help-circle', 'help-circle-outline') }}
      />
      <Tab.Screen
        name="Stats"
        component={StatsScreen}
        options={{ tabBarIcon: tabIcon('stats-chart', 'stats-chart-outline') }}
      />
      <Tab.Screen
        name="Profile"
        component={ProfileStackScreen}
        options={{ tabBarIcon: tabIcon('person', 'person-outline') }}
      />
    </Tab.Navigator>
  );
}

export default function App() {
  const [fontsLoaded, fontError] = useFonts({ SpaceGrotesk_700Bold });
  // Proceed even if the font fails to load: falling back to the system font is
  // far better than hanging on the splash forever (preventAutoHideAsync would
  // otherwise never be undone).
  const ready = fontsLoaded || !!fontError;

  // LaunchAnimation hides the native splash once its own copy of the logo is
  // on screen, so there is no blank frame. It plays once per cold start.
  const [launching, setLaunching] = useState(true);
  const endLaunch = useCallback(() => setLaunching(false), []);

  // The native splash stays up (preventAutoHideAsync above) until we're ready —
  // titles never flash in the fallback font, and there's no blank flash.
  if (!ready) return null;

  return (
    <View style={{ flex: 1 }}>
      <View
        testID="app-content"
        style={{ flex: 1, pointerEvents: launching ? 'none' : 'auto' }}
        accessibilityElementsHidden={launching}
        importantForAccessibility={launching ? 'no-hide-descendants' : 'auto'}
        aria-hidden={launching || undefined}
      >
        <AppRecoveryBoundary>
          <SafeAreaProvider>
            <ThemeProvider>
              {!isApiConfigured() || !isSupabaseConfigured ? <ConfigurationState /> : (
                <ConnectivityProvider>
                  <AuthProvider>
                    <ProgressProvider>
                      <AchievementsProvider>
                        <ThemedApp launching={launching} />
                      </AchievementsProvider>
                    </ProgressProvider>
                  </AuthProvider>
                </ConnectivityProvider>
              )}
            </ThemeProvider>
          </SafeAreaProvider>
        </AppRecoveryBoundary>
      </View>
      {launching && <LaunchAnimation onDone={endLaunch} />}
    </View>
  );
}
