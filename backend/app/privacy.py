"""Public privacy-policy page. Keep this aligned with the data flows in code."""

PRIVACY_POLICY = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/png" href="https://review.oneconcept.codingmoves.com/one-concept-icon.png">
  <title>One Concept — Privacy Policy</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; background: #0f1115; color: #e8eaf0;
           font: 16px/1.65 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { max-width: 760px; margin: 0 auto; padding: 40px 24px 64px; }
    h1 { font-size: 2rem; line-height: 1.2; margin: 0 0 0.5rem; }
    h2 { font-size: 1.2rem; margin: 2rem 0 0.5rem; }
    p, li { color: #c5cad6; }
    .updated { color: #9aa1b0; margin: 0; }
    a { color: #9fb2ff; }
    strong { color: #f5f7fb; }
  </style>
</head>
<body>
  <main>
    <h1>Privacy Policy</h1>
    <p class="updated">Effective: December 25, 2026</p>
    <p>One Concept is operated by Coding Moves. This policy explains the data
       used to provide the app, how it is protected, and how to delete your account
       or contact us about it.</p>

    <h2>Information used to provide the app</h2>
    <ul>
      <li><strong>Account information:</strong> your email address and authentication
          session are handled by Supabase Auth. The app uses the verified account
          identity to keep your data separate from other users.</li>
      <li><strong>Profile and learning information:</strong> a display name, optional
          short bio, built-in avatar selection or optional uploaded profile photo
          (stored in private Supabase Storage), learning timezone, followed topics,
          daily assignments, completed lessons and reviews, achievements, quiz attempts,
          streaks, likes, saved concepts, and reminder preferences.</li>
      <li><strong>Optional camera and photo access:</strong> if you scan another
          learner's profile QR code, the camera is used only on your device to read
          the link; camera frames are not uploaded. If you choose or take a profile
          photo, only the selected image is uploaded to private Storage.</li>
      <li><strong>Notification information:</strong> if you grant notification
          permission, the app sends an Expo push token and your device platform to
          our server so it can deliver the reminder times you choose.</li>
      <li><strong>Device-local information:</strong> encrypted authentication data and
          app caches may be stored on your device so the app can reopen and show
          recent learning content while offline.</li>
    </ul>

    <h2>How we use information</h2>
    <p>We use this information to sign you in, select and remember daily learning,
       calculate streaks, keep your saved and liked content, and send reminders
       when you enable them. We do not use the app for advertising, and the app
       does not include behavioural analytics or crash-reporting SDKs.</p>

    <h2>Optional public profile</h2>
    <p>Profile sharing is off by default. If you enable it, anyone with your link
       or QR code can view only the display name, bio, avatar, streaks,
       learned-concept count and individual achievements you select. Email
       addresses, saved concepts, account identifiers and private activity are not
       included. You can change these choices or turn sharing off in the app.
       Turning it off revokes the old link, including after you enable sharing
       again, but cannot erase screenshots or copies already made by a visitor.</p>

    <h2>Optional Connections</h2>
    <p>If you use Connections, we store requests, accepted relationships and blocks
       to provide your private lists and prevent unwanted invitations. Receiving
       new requests is off by default. The other learner sees only the profile
       information you currently choose to share. You can decline, cancel, remove
       or block a connection. Blocking stops connection requests; it does not make
       an otherwise public profile link private. Turn off sharing to revoke that
       link. We keep limited request-event timestamps to enforce invitation limits.</p>

    <h2>Service providers</h2>
    <p>We use Supabase to provide authentication, database, private Storage, and API
       infrastructure. We use Expo's push-notification service to deliver reminders
       when enabled. These providers process the information needed to operate those
       services. Our static website hosting provider processes technical request
       information needed to display browser pages.</p>

    <h2>Choices, retention, and account deletion</h2>
    <p>You can turn reminders off in the app. Signing out removes account-scoped
       app caches and attempts to deregister the current device from reminders
       while it is online. You can permanently delete your learner account and all
       associated profile, photo, learning, quiz, connection, and notification data
       at any time inside the app (<strong>Profile → Account &amp; support → Delete
       account</strong>) or by following the instructions at
       <a href="https://review.oneconcept.codingmoves.com/delete-account">review.oneconcept.codingmoves.com/delete-account</a>.
       Account and learning data remain associated with your account until you
       delete your account or we no longer need them to run the service.</p>

    <h2>Security</h2>
    <p>Private application requests use a verified account token, and access controls are
       designed to limit data access to the signed-in account. No method of
       internet transmission or storage is completely secure.</p>

    <h2>Your requests and contact</h2>
    <p>You can request access to, correction of, or deletion of your account data
       by emailing <a href="mailto:contact@codingmoves.com">contact@codingmoves.com</a>
       from the address associated with your account. We may need to verify the
       request before acting on it.</p>

    <h2>Changes to this policy</h2>
    <p>We may update this policy when the app or its data practices change. The
       current version is published at this address, with its effective date.</p>
  </main>
</body>
</html>"""
