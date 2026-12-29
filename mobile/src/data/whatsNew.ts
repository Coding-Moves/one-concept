import Constants from 'expo-constants';

/**
 * Release highlights shown in the one-time "What's New" card.
 *
 * The current version is read from the running app (`expo.version` in
 * app.config.js, via expo-constants) — the single source of truth — so it can
 * never drift from what's shipped. Each release, add an entry here whose
 * `version` matches the new `expo.version`. A version with no matching entry
 * simply shows no card.
 *
 * CONTENT POLICY: every release includes a nonempty entry focused on new
 * features and user-visible improvements — what's new and what's better.
 * Describe real benefits in a few short bullets, not error lists, technical
 * diagnostics, or internal maintenance. This replaces the features-only rule
 * from issue #97 at the owner's request; see RELEASING.md.
 */
export interface WhatsNewEntry {
  version: string;
  highlights: string[];
}

export const WHATS_NEW: WhatsNewEntry[] = [
  {
    version: '1.11.1',
    highlights: [
      'Stay focused on your lesson in Today, History, and Saved without unreliable outside tutorial and reading searches.',
    ],
  },
  {
    version: '1.11.0',
    highlights: [
      'Fresh One Concept Open Book app icon, opening animation, and splash screen across your device and account pages.',
      'Scannable daily lessons with a thumb-friendly completion bar, smoother loading placeholders, and clearer profile and connection controls.',
      'Manage your account directly from Profile with permanent in-app account deletion, quick privacy policy access, and Coding Moves support.',
    ],
  },
  {
    version: '1.10.21',
    highlights: [
      'Move through your review queue with Back, Previous, and Next controls that keep your filters in place.',
      'See newer lesson corrections separately, so you can review the current version with clearer context.',
      'More topics can receive a private, human-reviewed draft when an active learner is close to finishing available lessons.',
    ],
  },
  {
    version: '1.10.20',
    highlights: [
      'Reset your password with clear requirements and a choice to show what you typed.',
      'Reviewers can check and publish lessons with fewer steps in the review workspace.',
    ],
  },
  {
    version: '1.10.19',
    highlights: [
      'Keep learning from each lesson with quick links to video tutorials and more reading.',
      'Read long flashcard questions clearly, with reviewer details available from Card information.',
      'Save profile photos with clearer guidance when a connection takes too long.',
    ],
  },
  {
    version: '1.10.18',
    highlights: [
      'Save a camera or gallery photo to your profile with smoother handling for larger images.',
    ],
  },
  {
    version: '1.10.17',
    highlights: [
      'Save a profile photo from your gallery or camera more reliably.',
      'Keep your preferred name and short bio in view while editing with the keyboard open.',
    ],
  },
  {
    version: '1.10.16',
    highlights: [
      'Choose the topics you want to follow before receiving personalized lessons.',
      'Read lesson examples and code more clearly, including on narrow screens.',
      'Edit your profile with the keyboard in view and prepare gallery or camera photos for upload.',
    ],
  },
  {
    version: '1.10.15',
    highlights: [
      'Get your daily learning reminder at your chosen time through improved background delivery.',
    ],
  },
  {
    version: '1.10.14',
    highlights: [
      'Keep the same unfinished daily lesson until you mark it Learned, and see Today refresh when you return to the app.',
      'Preview and save a profile photo, and see your bio on your profile before choosing what to share.',
      'Share a clearer profile card and connect with friends through simpler profile and privacy controls.',
    ],
  },
  {
    version: '1.10.13',
    highlights: [
      'More lessons from the existing library can become complete cards with reviewed explanations, a flashcard, and three practice questions.',
    ],
  },
  {
    version: '1.10.12',
    highlights: [
      'More existing lessons can gain a human-reviewed flashcard and three practice questions, giving you more ways to practice what you learn.',
    ],
  },
  {
    version: '1.10.11',
    highlights: [
      'More lessons from the existing library can gain reviewed sources, a flashcard, and three practice questions before they reach your feed.',
    ],
  },
  {
    version: '1.10.10',
    highlights: [
      'More existing lessons can receive a reviewed flashcard and three practice questions before their updates reach your feed.',
    ],
  },
  {
    version: '1.10.9',
    highlights: [
      'Open Card information from the three-dot menu to see a lesson’s topic, version, and verified reviewer.',
      'See who checked your daily lesson and when, with the same details available for saved lessons.',
      'Practice with a flashcard and three questions as more existing lessons receive a complete human review.',
    ],
  },
  {
    version: '1.10.8',
    highlights: [
      'Add a profile photo, choose a built-in avatar, and write a short bio that stays under your control.',
      'Share your learning profile by QR code and connect directly with other learners when you choose.',
      'Get clearer profile-sharing choices and more reliable lesson refill behind the scenes as new learning content is reviewed.',
    ],
  },
  {
    version: '1.10.7',
    highlights: [
      'Read lessons and quizzes with clearer formatting for code, emphasis, and examples.',
      'Choose quiz answers with clearer selection and result cues.',
      'Review your profile before sharing it and manage learning preferences with simpler controls.',
    ],
  },
  {
    version: '1.10.6',
    highlights: [
      'Learn how new lessons are checked by human reviewers from the About screen.',
    ],
  },
  {
    version: '1.10.5',
    highlights: [
      'See a clear confirmation when your preferred name has been saved.',
      'Know when profile sharing choices are saved, with clearer guidance before leaving unsaved changes.',
      'Manage connections and notification preferences with controls that respond as soon as you use them.',
    ],
  },
  {
    version: '1.10.4',
    highlights: [
      'Explore learning paths by topic and subtopic, then revisit lessons with flashcards and quizzes.',
      'See expanded achievements and a clearer view of your learning progress.',
      'Share your profile by QR code and build mutual connections with friends.',
      'Keep saved lessons and progress moving through weak connections with clearer retry guidance.',
    ],
  },
  {
    version: '1.10.3',
    highlights: [
      'Explore learning paths by topic and subtopic, then revisit lessons with flashcards and quizzes.',
      'See expanded achievements and a clearer view of your learning progress.',
      'Share your profile by QR code and build mutual connections with friends.',
      'Keep saved lessons and progress moving through weak connections with clearer retry guidance.',
    ],
  },
  {
    version: '1.10.2',
    highlights: [
      'Explore topic and subtopic learning paths, with interactive flashcards and quizzes to revisit what you learned.',
      'Track your progress with expanded achievements and personal learning analytics.',
      'Edit and share your profile with a QR code, and connect with friends through mutual requests.',
      'Keep learning through weak connections with clearer sync, retry, and recovery messages.',
    ],
  },
  {
    version: '1.10.1',
    highlights: [
      'Recover gracefully when the service is unavailable, with clear next steps instead of technical error messages.',
      'Keep your saved learning changes visible and retry them when a connection or server problem pauses syncing.',
      'Switch accounts with stronger protection for your saved lessons and pending learning activity.',
      'Get clearer guidance when your app setup needs attention, so connection problems are easier to understand.',
    ],
  },
  {
    version: '1.10.0',
    highlights: [
      'Earn permanent badges for your learning streaks, with credit for milestones you have already reached.',
      'Explore your achievement collection from Profile and see your next milestone.',
      'Celebrate newly earned badges together, then revisit them whenever you like.',
      'Read our privacy policy directly from About to understand how your data is handled.',
    ],
  },
  {
    version: '1.9.1',
    highlights: [
      'Keep your learning streak going with daily reviews when no new lesson is available.',
      'Explore your full learning history, load older lessons, and search what you have loaded.',
      'Pull or tap to refresh your learning screens, with downloaded lessons available offline.',
      'Enjoy clearer offline notices and profile details that adapt to larger text.',
    ],
  },
  {
    version: '1.9.0',
    highlights: [
      'Keep learning with daily reviews when you have explored the available new lessons.',
      'Revisit your complete learning history and search the lessons you have loaded.',
      'Refresh your learning screens with a pull or a tap, while keeping downloaded content available offline.',
      'Read clearer offline notices and see your full profile details at larger text sizes.',
    ],
  },
  {
    version: '1.8.0',
    highlights: [
      'Read saved lessons and examples offline after they download to your device.',
      'Likes, saves, and progress sync automatically when you reconnect or reopen the app.',
      'Choose topics offline and keep your selections between visits.',
      'Enjoy a lighter startup and find older saved lessons with search and topic filters.',
      'Show or hide your password when signing in or creating an account.',
      'Refreshed account emails make confirmation, password resets, and security updates clearer.',
    ],
  },
  {
    version: '1.7.1',
    highlights: [
      'Stay signed in and keep reading cached lessons on a weak connection.',
      'Animated offline screens now include a Try again button to reload missing content.',
      'Clearer sign-in guidance when your connection is unavailable.',
    ],
  },
  {
    version: '1.7.0',
    highlights: [
      'Works offline — read, like, save, and mark concepts learned with no connection, and everything syncs automatically the moment you’re back online.',
    ],
  },
  {
    version: '1.6.0',
    highlights: [
      'Saved concepts now has its own screen — search your saves and filter them by topic.',
    ],
  },
  {
    version: '1.5.0',
    highlights: [
      'Forgot your password? You can now reset it right from the sign-in screen.',
      'Tap any concept in History or your Saved list to open it again in full.',
      'The About screen now links to our GitHub and a quick way to send feedback.',
    ],
  },
  {
    version: '1.4.1',
    highlights: [
      'New About screen — tap About on your profile to see the app version and what One Concept is all about.',
    ],
  },
  {
    version: '1.4.0',
    highlights: [
      'See how loved a concept is — every card now shows how many people have liked it.',
    ],
  },
];

/** The running app's version, or null if it can't be read. */
export const CURRENT_VERSION: string | null = Constants.expoConfig?.version ?? null;

/** Highlights for the version the app is currently running, if any are defined. */
export function currentEntry(): WhatsNewEntry | null {
  if (!CURRENT_VERSION) return null;
  return WHATS_NEW.find((e) => e.version === CURRENT_VERSION) ?? null;
}
