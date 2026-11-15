# Voice transcription

Voice notes in ordinary chats can be transcribed on demand from the CC button.
The transcript appears in a small dialog rather than expanding the bubble. The
button does not start the microphone or play the note. Each request asks for
consent before the recording is sent to OpenAI's transcription API. OpenAI's
service and data-handling policies apply; this is not on-device transcription.
The transcript is not saved by MatChat and disappears on reload.

This is off until an operator sets `TRANSCRIPTION_OPENAI_API_KEY` on the server.
A separate key keeps this opt-in independent of other AI features. Audio must
have a verified upload size of at most 10 MiB; legacy files without a measured
upload size cannot be transcribed. The endpoint checks the current chat member,
requires an unlocked account and explicit consent, is rate-limited (failing
closed if the limit store is unavailable), and refuses secret, encrypted, timed,
deleted and non-voice messages. A deployed server also needs network access to
OpenAI. There is no claim that the provider retains no data; review its current
terms and your deployment's obligations before enabling this feature.
