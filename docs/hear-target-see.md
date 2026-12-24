# Hear, target, see: how Astra Live reacts

This is the design behind Astra Live's listening, clicking and screen capture.
It replaces fixed timers and one-off guesses with three rules.

1. **Listen for meaning, not only for silence.** How long to wait depends on what was said.
2. **Hold the control, not its position.** A click asks the real control where it is *now*.
3. **Wait for the screen, not for the clock.** Continue when the screen reacts and settles.

## 1. Hearing (`src/stt`)

`SpeechDetector` works in 20 ms frames.

- The room's noise level is the quiet end of the last two seconds. It keeps updating while you
  talk, so a fan that starts mid-sentence cannot hold the sentence open.
- Speech must last about 60 ms to count, so a key tap does not start a sentence.
- 320 ms of sound from before the start is kept, so first words are not cut.

`TurnListener` decides when you are done.

- After 200 ms of quiet it starts a **draft** transcript (local Whisper only: a cloud service
  would be billed for drafts that are thrown away). If you go on talking, the draft is dropped.
- The words then choose the wait:

  | The draft is… | Example | Quiet needed |
  | --- | --- | --- |
  | a whole command | "scroll down", "stop" | 320 ms |
  | anything else | "find me a hotel in Coorg" | 640 ms |
  | clearly unfinished | "open Chrome and…" | 1500 ms |

- If the draft is not ready after 640 ms, Astra Live waits for it, up to 1500 ms: its words are
  the result, so nothing could be delivered sooner.
- With a base or larger local model, only as much audio as was spoken (at least 10 s) is
  processed instead of Whisper's fixed 30 s. If the text repeats itself or is empty, the full
  window is used. Tiny models always get the full window, because they loop without it.
- Sentences are transcribed side by side and delivered in order. None is dropped because another
  one is still being transcribed.
- App names (and, for local Whisper only, open window titles) are given to the recogniser as
  vocabulary. Window titles never go to a cloud speech service.

### Listening off, and noisy rooms

Volume cannot tell a TV from a person, so there are two answers.

- **Listening off** (`LiveSessionManager.setMuted`). The task and the voice connection stay. The
  service gets two seconds of silence, so that the last sentence ends, and then one short piece of
  silence a second: Gemini hangs up after about two minutes without any sound. No sound from
  the room is sent.
- **Noisy room** (`src/brain/for-me.ts`). A small model answers one question: were these words said
  to Astra Live? It gets the words, the running task, recent requests and any open question. The
  words go to no new service: the one that hears the microphone is asked, or the Action Brain's
  when speech is recognised on this PC. The title of the window in front is added only when that
  service sees the screen anyway.
  - "Stop" and a plain yes or no to an approval never wait for the check.
  - Saying the same thing again within 20 seconds is believed.
  - Without an answer in three seconds, or without a small model to ask, only words that begin like a
    request count.
  - Starting before the end of a sentence is off, because nobody has checked the words yet.

## 2. Targeting (`src/driver/ui-map.ts`, `src/brain/targeting.ts`)

- UI Automation runs in a worker thread. An app that hangs cannot freeze Astra Live.
- An `element_id` belongs to one real control for the whole task. Ids are never reused, so an id
  from an older list means the same control or nothing.
- The worker keeps the live handle. Just before a click it asks that control for its current
  name, position and state, and checks what is really on top at that point.

  | Finding | What happens |
  | --- | --- |
  | It moved | Click where it is now |
  | It was redrawn (same role and name, only one) | Click the new one |
  | It is gone, renamed or disabled | Do not click. Return a fresh screenshot |
  | Something covers it | Try another visible part, else say what covers it |

- A label must really match. "Search flights" is not "Flights". Two equal matches are a question,
  not a coin toss.
- For targets only visible as pixels, the area around the point must still look as it did in the
  picture the model saw. `look_closer` returns a full-resolution crop, and the next click can be
  given inside that crop.
- Keys are only sent if the window that was in front when the model looked is still in front.
- The safety check also reads the control's real name, not only the label the model gave it.

## 3. Seeing (`src/capture`, `src/renderer/eye`)

- When you start talking or a task starts, a hidden window opens one local video stream of the
  current display. It closes after three idle minutes and when the session stops. A picture is
  taken from the newest frame. Nothing leaves the PC until a task needs a picture.
- If the stream cannot open, single screenshots are used. They are slower (about 0.7 s each).
- After an action it waits for the first visible change, then for a short quiet, with a limit.
- Astra Live's own overlay is left out of captures, so its highlight neither hides the page nor
  counts as "the screen changed". Tray → **Show Astra Live in recordings** turns this off for demos.

## 4. Follow-ups

Talking during a task no longer kills it. The new words are added to the running task: Codex gets
them at once through `turn/steer`, other brains with the next tool result. A batch of steps stops
at the next step boundary. "Stop" still stops at once.

Each goal gets its own clean Codex thread, prepared in advance, plus a short summary of the last
few goals. Old screenshots no longer pile up and slow later requests.

## 5. Speed

**Starting early (`src/brain/early-start.ts`).** While you are still talking, a quick, rough look
at the words can already open or focus a known app or site ("open Notepad and…"). Nothing else
starts early: no clicking, typing, sending or terminals. "Open Chrome, no, Edge" waits. The brain
is told what was already done. This needs local Whisper or a live model; a cloud speech service
only returns whole sentences.

**No model for plain searches.** "Open Chrome and search for hotels in Goa" opens the results page
directly. A search without a site or browser still goes to the brain, because it may mean the
search box of the app in front.

**Planning once.** `run_steps` takes up to 8 steps. A step can name the window it expects, and a
click by label waits up to 2.5 s for its control to appear. Anything unexpected stops the batch
and shows the model the screen. With `done_message` a successful batch ends the task without
another model turn.

When a batch opens a new tab or document and then types, Astra Live first checks that something new
really opened: another window, another title, or (for apps that keep one title) a visible change.
If not, nothing is typed and the model gets a fresh picture. It is a pause, not a ban: having
looked, the model may type there. Typing without a "new tab" step is never affected.

**Fast model first** (ChatGPT brain; switch in the panel). A quick model starts. After repeated
failures, or when it asks to, it hands over its progress to the model you chose.

**Live audio + video** (brain "Live audio + video"). One model hears you and sees the screen about
once a second, and acts directly. This streams your screen to Google or OpenAI for as long as the
session runs, and is billed by them. Its actions run in order, and if one fails the waiting ones
are dropped. Long jobs go to the careful brain of the same provider. "Stop" is recognised locally
from the transcript. Gemini sessions compress old context, since Google otherwise ends audio and
video sessions after two minutes.

**Never silent.** If the live model hears a request and ends its turn without acting or answering,
Astra Live gives the request to the careful brain. What the model says is shown as a caption when
spoken replies are off.

## 6. Drawing (`src/brain/strokes.ts`)

`draw_strokes` draws up to 200 curves, lines and ellipses with the mouse in one call. The model
names the empty part of the canvas and plans the picture in a square of its own, so a circle stays
round on a wide screen. Astra Live refuses an area with buttons in it, asks before drawing in
anything that is not a known drawing app, and lets go of the mouse at once on "stop".

`area` strokes paint the inside of a shape, and `draw_strokes` can be a step of `run_steps`, so one
call holds many colours and brush sizes. With "Fast model first" on, detailed artwork goes straight
to the chosen stronger model; which one that is matters more than anything else here.

**Pictures from an image model.** `create_image` uses the Gemini key, or else the OpenAI key. Astra
Live always shows a card first with the description, the service and the cost; the model cannot
skip it. The picture is saved in Pictures\Astra Live, copied, and pasted only if the same window is
still in front.

## 7. Any app

`open_app` knows every app in the Start menu (`src/driver/installed-apps.ts`) by the name people use:
without the maker, the version or brackets. A name that fits several apps gives the model a choice,
and a missing app is reported instead of being replaced by a website.

Nothing here is made for one program. Apps without a controls list (games, Adobe apps) are worked
from the picture. Clicks, drags and scrolling can hold Ctrl, Shift or Alt. `wait` with
`until_change` returns when the screen changes, up to a minute, for an opponent's move or an
export. A task may take 40 rounds with the API brains.

## Deliberately left out

- **Pressing buttons through UI Automation instead of the mouse.** Many web controls listen for
  pointer events and ignore it.
- **Repeating a click that seemed to do nothing.** The first one may have worked.

**What a control holds.** The controls list includes the current state: text in a field, a slider's
value, on/off, selected. Password fields are never read and text that looks like a secret is hidden.
`set_value` sets a slider exactly through Windows instead of aiming at a pixel.

**Giving up.** When the quick model ends with "I couldn't…", the stronger model continues from the
current screen. This never happens after the user said no to something.

**The reader is its own process.** UI Automation calls can hang while an app is busy (Premiere
loading a project). Ending a worker thread in the middle of such a call aborted all of Astra Live, so
the reader now runs as a child process that can be stopped safely.

## Ask before acting

`src/brain/ask-policy.ts` decides when the approval card appears: **Careful**, **Balanced** (default) or **Hands-free**.
Payments, passwords and system changes always ask.

- `src/brain/guard.ts` says what an action could do. `src/brain/place.ts` says where the keys land, from the control
  that has the keyboard: Delete in text, a cell or a timeline is a small edit; on a file or an email it is not; if
  that is unclear, it asks.
- Only the user's own words, typing and clicks can change the choice. Never pass it text from the screen or a model.
- "Go hands-free" or "be careful" lasts one task, and so does the card's "Allow for this task".
