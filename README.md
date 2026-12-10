# The Makster Game Show

A self-hosted, live game show for your living room. It has a board round with phone buzzers, a wager round (one closest-guess final question, or a blindfolded "Guess Who Am I"), and a winner crowning. It ships with a sample show of general trivia; swap in your own questions, contestants and photos.

- **TV display** (`/display`): the show itself. It never shows answers, host notes or Round 2 hints before they're revealed.
- **Host panel** (`/host`): your controls, with answers, notes, hints, scoring and undo.
- **Buzzers** (`/buzz`): each contestant uses their own phone (Android or iPhone).

Everything runs on your laptop over your home Wi-Fi. **No internet is needed during the show.**

---

## 1. Install (once)

Install **Node.js 18 or newer** (the LTS version) from nodejs.org. That's it.

## 2. Run the show

**Double-click `Start The Makster Game Show.bat`** in this folder. It:

1. installs everything the first time (this one time needs internet, about a minute);
2. starts the show server in its window (the phone QR code is shown there);
3. opens the **host panel** in Chrome, and the **TV display** in its own clean window without an address bar. Drag that window onto the TV and press **F** for full screen. That window is allowed to play sound straight away, so no "Start display" click is needed, even after a reload;
4. restarts the server automatically if it ever crashes, and carries on with the same game (it's saved, so nothing is lost).

**Closing the black launcher window stops the show.** Double-clicking the file again while the show is running just reopens the host and TV windows. Tip: right-click the file → *Send to → Desktop (create shortcut)*.

If you prefer a terminal, `npm install` once and then `npm start` does the same, without opening the browser windows.

The launcher window (or terminal) prints something like:

```
  TV display : http://localhost:3000/display
  Host panel : http://localhost:3000/host
  Phones     : http://192.168.1.20:3000/buzz
  Host on a tablet: http://192.168.1.20:3000/host?key=a1b2c3
  TV on another device: http://192.168.1.20:3000/display?key=d4e5f6
```

…followed by a QR code for the phones.

- **TV:** plug the monitor into the laptop and put the TV display window on that screen. If you open the display URL yourself in a normal browser tab (instead of using the launcher), click **Start display** once, because browsers need one click before they allow sound. Press **F** to toggle full screen.
- **TV on another device** (a smart TV or second laptop): use the "TV on another device" link, which includes its own key. Without it, other devices can't open the TV display, so contestants can't peek at Round 2 from their phones.
- **Host:** open the host panel URL in another Chrome window on the laptop. To host from a tablet instead, use the "Host on a tablet" link, which includes a secret key. Keep that link away from the contestants, because it shows the answers.

Stop the server by closing the launcher window (or **Ctrl+C**). Game state is saved after every action, so you can stop and start any time.

## 3. Connect the phones

1. All phones must be on the **same Wi-Fi** as the laptop.
2. Scan the QR code on the host panel (under "Connect phones"), or press **Show QR on TV** so everyone can scan it from the TV. You can also type the `http://192.168.x.x:3000/buzz` address.
3. Each person taps their name. The phone remembers it. If the page reloads or Wi-Fi drops, it reconnects automatically.
4. On the host panel, every player should show a **green dot**. Press **Test buzzers**, have everyone press, and the TV shows who was first.

If a phone can't connect:

- **Windows firewall:** the first time you run `npm start`, Windows asks whether to allow Node.js. Tick **Private networks**. If you missed it, open *Windows Security → Firewall → Allow an app* and allow Node.js on Private networks.
- **Network type:** make sure your Wi-Fi is set to **Private**, not Public, in Windows network settings.
- **Guest networks:** some guest Wi-Fi networks block devices from talking to each other. Use the main network instead.
- **Wrong address:** if the printed address is wrong (for example, you have VPN or virtual adapters), the console lists the other addresses. Try those instead.

If a phone dies mid-game, use **Give buzz to …** on the host panel (under the buzzer controls) to award the buzz by hand.

## 4. Running the show

| Key | Action |
|---|---|
| `Space` / `→` | Next screen (on the Double Points splash or a picture-first question: show the question; on a finished question: back to the board) |
| `←` | Previous screen |
| `B` | Open / close buzzers |
| `C` / `W` | Correct / Wrong (Round 1 and Round 2) |
| `R` | Reveal answer |
| `M` | Show media (image or video) / Round 2 picture |
| `A` | Play audio |
| `H` | Next hint (Round 2) |
| `Esc` | Back to board |
| `U` or `Ctrl+Z` | Undo last action |
| `T` | Buzzer test on/off |

**Flow:** title → meet the contestants (one card per Next) → **join QR code** → categories face down → one category per Next → **board**.

**Rules** are never shown on the TV. Press **📜 Rules** at the top of the host panel and read them out whenever you like.

**Round 1:**

1. Click a tile on the host panel: the question appears on the TV and **the buzzers open immediately**.
2. If the question has a picture, audio or video, it stays hidden until you press **Show image**, **Play audio** or **Play video**. A picture can also come first (`"image_timing": "image_first"`): the TV shows only the picture, and the question and buzzers wait until you press **Show question on TV** (`Space`). With `"together"`, both appear at once.
3. `B` closes or re-opens the buzzers if you need to (for example, to hold them until a clip has played: they re-open when it ends). To open them by hand instead, switch off "Open buzzers as soon as I click a question tile" in Settings.
4. The first buzz wins and everyone else's phone locks. The host panel shows who was first and how far behind the others were.
5. Mark the answer:
   - **Correct** adds the tile value and returns to the board.
   - **Wrong** subtracts the value (configurable), locks that player out, and reopens the buzzers for everyone else.
6. If nobody gets it, press **Reveal answer**, then **Back to board**.

**Questions with several parts** (for example "name all 6 Infinity Stones"): the host panel lists the parts with a tick box each.

1. When someone buzzes and names some of them, tick the ones they got and press **Award N parts**. They score the part value for each one (100 per stone, for example).
2. They're locked out and the buzzers reopen, so the others can steal the parts that are left.
3. The tile ends when all its points are won. A steal never pays more than what's left: if Infinity Stones are 100 each on a 500 tile, any 5 win the full 500, so one stone is free.
4. **All of it** (`C`) gives the buzzing player every part that's left. **Wrong** works as usual. If parts are left over, **Reveal answer** and **Back to board** close the tile.

Once the first part is found, the TV shows each found part with who found it, and how many points are left.

**Double points tile:** one tile in the last category (**Wordplay** in the sample show) is worth double. Only your host panel marks it (a gold **×2** badge); the TV and phones give nothing away until you click it.

1. Click the tile: the TV shows a **Double Points** splash with its own sound. The buzzers are still locked.
2. Press **Show question on TV** (`Space`). The question appears and the buzzers open.
3. **Only the first player to buzz may answer. There is no steal.** Correct wins double the tile value; wrong loses double (even if you've switched wrong-answer penalties off).
4. After a wrong answer, press **Reveal answer**, then **Back to board**. If nobody buzzes, do the same: no points change.

If a buzz was a genuine accident, **Undo**, or **Cancel** before you've judged it, starts the tile over.

**Round 2 (Final question):** shows with a `final` question in `content.json` (like the sample show) play Round 2 as one question for everyone, Final Jeopardy style:

1. On the Round 2 intro screen, everyone **enters their wager on their own phone** (same limits as below). You can type a wager in for someone. Explain the rules while they wager: the **closest guess wins** their wager, **everyone else loses** theirs, and if two or more are equally close they all win.
2. Press **Show the final question** (`Space`). The question goes straight onto the TV and phones and **locks the wagers**, so it waits until everyone has one (0 is fine). Everyone types a number on their phone; the TV only shows who has locked in.
3. Press **Reveal answer & closest** (`R`). The TV shows the answer, every guess and who was closest. Anyone with no answer loses. Amounts stay hidden.
4. Then the **wager reveal**, as below.

**Round 2 (Guess Who Am I):** for shows with a `round2` list and no `final` question.

The turns go from the **lowest Round 1 score to the highest**, so the leader plays last (ties go by seat order). The order is set when you move into Round 2 and stays fixed once a turn has started; you can still jump to any turn from the screen list.

1. On the Round 2 intro screen, everyone **enters their wager on their own phone**. The limit is their score, or the minimum you set on the host panel if that's higher (default 500; change it any time). You can also type a wager in for someone.
2. Blindfold the player whose turn it is, then press **Show picture**. Everyone else sees the mystery person on the TV.
3. Press **Next hint** and read it aloud. Each hint appears on the TV under the picture.
4. Mark each spoken guess **Correct** or **Wrong**.
   - Correct wins the wager.
   - Three wrong guesses, or running out of hints, loses it.
5. The TV shows the name, but **not the wager, and scores don't move yet**.
6. After the last turn comes the **wager reveal**. Pick any order: **Spotlight** puts a player on the TV with a drum roll, and **Reveal wager** shows the amount and updates their score. Final standings unlock once all wagers are revealed.

**Finale:** final standings → tiebreaker (only if the top score is tied) → winner crowning. The show ends on the winner screen.

**Tiebreaker:** a number question such as "guess my weight". The tied players type their answers on their phones. Press **Reveal** (`R`) and the closest guess wins. If two are equally close, ask the next question.

**Mistakes:**

- **Undo** reverses the last host action, and you can undo several in a row.
- To fix a score directly, click it on the host panel and type the new value, or use the **±** buttons. If that changes who is in the lead, any winner or tiebreaker already set is cleared and the crown follows the new scores.
- **Undo** leaves mute, the TV QR code and the buzzer test as they are. A video stays on screen, but playback stops.

## 5. Editing the content

Each **show** (one board) is a folder in `shows/`:

```
shows/
  sample-show/              <- the sample show that ships with the app
    content.json            <- ALL text: names, questions, answers, hints, rules
    media/
      contestants/          <- contestant photos
      questions/            <- question pictures / audio / video
      round2/               <- mystery-person reveal images
media/sfx/                  <- sound effects shared by all shows
```

You can edit `content.json` in any text editor, or on the host panel under **Shows & runs → Shows → Edit content**. The built-in editor checks for mistakes before saving.

Media paths in `content.json` are relative to the show's `media/` folder. For example, `"photo": "contestants/alex.jpg"` means `shows/<your-show>/media/contestants/alex.jpg`. JPG, PNG, SVG, MP3, WAV, MP4 and WEBM all work.

```jsonc
{
  "show": { "name": "Trivia Night Live", "tagline": "..." },
  "contestants": [ { "name": "Alex", "photo": "contestants/alex.jpg" }, ... ],
  "rules": [ "Heading\nBody text of the slide", ... ],
  "categories": [
    { "name": "Movies",
      "tiles": [
        { "value": 100, "question": "...", "answer": "...", "host_note": "...",
          "image": "questions/pic.jpg", "image_timing": "image_first", "audio": "questions/clip.mp3",
          "video": "questions/clip.mp4", "answer_image": "questions/answer.jpg" },
        { "value": 500, "question": "Name all 6 Infinity Stones.", "answer": "Space, Mind, ...",
          "parts": [ "Space", "Mind", "Reality", "Power", "Time", "Soul" ], "part_points": 100 },
        ...
      ] },
    ...
  ],
  "round2": [
    { "for_contestant": "Alex", "answer": "Albert Einstein", "image": "round2/einstein.jpg",
      "host_note": "...", "hints": [ "hint 1", "hint 2", "hint 3", "hint 4", "hint 5" ] },
    ...
  ],
  // or, instead of "round2": one closest-guess question for everyone's wager
  "final": { "question": "How tall is Mount Everest, in metres?", "answer": 8849, "unit": "m", "host_note": "..." },
  "tiebreakers": [ { "question": "Guess my weight", "answer": 75, "unit": "kg" } ],
  "settings": {
    "double_multiplier": 2,                // double points tile: win or lose the tile value times this
    "wrong_answer_penalty": true,          // wrong answers subtract the tile value
    "reveal_answer_on_correct": false,     // true = show the answer on the TV after a correct answer (tiles with an answer_image always do)
    "auto_open_buzzers_on_question": true, // open buzzers as soon as a tile is clicked
    "auto_open_buzzers_after_media": true, // re-open buzzers when audio/video finishes
    "round2_max_guesses": 3,
    "round2_hint_scaling": false,          // true = payout shrinks with each extra hint used
    "round2_hint_multipliers": [1, 0.8, 0.6, 0.4, 0.2],
    "round2_wager_floor": 500              // everyone may wager at least up to this (changeable live)
  }
}
```

Field notes:

- `image`, `audio`, `video`, `answer_image` and `host_note` are optional.
- **Picture timing:** `image_timing` says when a question's `image` appears on the TV. `"question_first"` (the default): the question shows and the picture waits for **Show image**. `"image_first"`: the picture shows and the question waits for **Show question on TV**; the buzzers open with the question. `"together"`: both at once.
- **Parts:** `parts` lists the things a multi-part answer needs (at least 2). Each is worth `part_points`, or the tile value divided by the number of parts if you leave that out. A tile never pays more than its value in total.
- **Double points:** add `"double": true` to exactly one tile in the 5th category (on a smaller board, the last one), and remove it from the old tile when you move it. With none or more than one, you get a warning in the launcher window at startup and in the show editor. With more than one, only the first in that category counts.
- In `rules`, a line break (`\n`) separates a rule's heading from its text (host panel only).
- **Final question:** with a `final` question, Round 2 is that one question (closest guess wins the wager, everyone else loses theirs) and any `round2` list is ignored. Leave `final` out to play Guess Who Am I.
- In `round2`, `image` is the picture of the mystery person shown on the TV. An optional `answer_image` replaces it at the reveal.
- `for_contestant` can be a contestant's name or seat number (`1`–`3`). The order of `round2` entries doesn't matter: turns are played lowest score first.
- Boards don't have to be 5×5. You can have up to 8 categories, up to 10 tiles each, and 1–6 contestants.
- To change a sound, replace the file in `media/sfx/` with your own `.wav` of the same name. Run `npm run sfx` to regenerate the defaults.

### Making it your own show

The sample show (**Trivia Night Live**) is general trivia with three placeholder contestants (Alex, Jordan and Sam). To make your own board:

1. On the host panel, open **📚 Shows & runs → Shows → Duplicate** (or copy `shows/sample-show` to a new folder).
2. Edit its `content.json`: your contestants' names, your categories, questions and answers.
3. Put your photos, pictures and audio in its `media/` folder.
4. Set `"defaultShow"` in `config.json` to the new folder's name so it opens on start.

### Keeping your shows private

Real boards usually have names, photos and inside jokes you don't want in a public repo. Keep them in a **separate folder** (for example a private git repository) and point the game at it with `dataDir` in `config.json`:

```json
{
  "dataDir": "D:/My Shows",
  "defaultShow": "my-show"
}
```

That folder holds `shows/` (one folder per board, as above) and `runs/` (saved games). The game reads shows from there and saves runs there, and the launcher window prints a **Shows from** line so you can check. `config.json` is never committed, so the path and your host and TV keys stay on your laptop. Remove `dataDir` to go back to the sample show.

## 6. Shows, runs and replays

- A **show** is a board (a `shows/<name>/` folder). To make another version with different categories and questions, go to **Shows & runs → Shows → Duplicate**. This copies the content and media into a new folder, which you can then edit.
- A **run** is one playthrough. Every run is saved automatically in `runs/` (in your data folder, if you set `dataDir`) with:
  - its own frozen copy of the board
  - the scores and the exact screen it reached
  - full undo history
  - a timeline of every buzz, answer and wager
- In **Shows & runs → Saved runs** you can:
  - **Resume** a run exactly where it stopped.
  - **Replay** a run: start a fresh run with that same board, even if you've since edited the show.
  - **Recap** a run: see its final scores and timeline.
  - **Rename** or **Delete** a run.
- **Shows → Start new run** plays any show from the beginning.

Every time you start the server, it opens a **new run** of the last show at the title screen, using the latest `content.json`. The previous run stays saved: to carry on with it, open **📚 Shows & runs** and press **Resume**. (A run that was never touched is replaced rather than kept, so restarts don't pile up empty runs.)

If the server crashes, the launcher restarts it and the game carries on from exactly the same screen and scores. To make every start resume the last game instead, add `"resumeOnRestart": true` to `config.json`.

A run keeps the board as it was when it started. After editing photos or questions in a text editor, start a new run to see the changes.

## 7. Pre-show checklist

- [ ] Double-click `Start The Makster Game Show.bat` once beforehand so the first-time install is done while you still have internet (optional extra check: `npm test` plays a full simulated show in about 10 seconds)
- [ ] Your own show is set up (contestant names, photos, questions) and `defaultShow` in `config.json` points at it
- [ ] Round 2 final question (or mystery people and hints), tiebreakers are filled in
- [ ] The double points tile is the one you want (gold ×2 badge on the host board), and the launcher window shows no "please check" warnings
- [ ] **Shows & runs → Shows** shows your show as **ready**, with no missing-media warnings
- [ ] **Shows → Start new run** gives you a clean run for the night (name it!)
- [ ] Laptop is plugged in, sleep is off, notifications are off (Focus mode), and Wi-Fi is on the main network
- [ ] TV display window is on the monitor and full screen (`F`)
- [ ] Sound check: **Settings → Sound check** plays through the TV speakers
- [ ] Phones joined: all green dots on the host panel. Tell players to turn off auto-lock or keep the screen awake.
- [ ] **Test buzzers** with everyone, then stop the test
- [ ] Walk through one audio or picture question in a throwaway run if you added your own media
- [ ] Blindfolds ready for Round 2 (Guess Who Am I shows only)

## Troubleshooting

- **No sound on the TV:** click **Start display** on the display page. Check that the host panel isn't on **🔇 Muted**.
- **A phone says "Reconnecting…":** it retries every couple of seconds on its own. Reloading the page also works, and it keeps the player's seat.
- **"Port 3000 is already in use":** the show is already running in another window. You can also change `port` in `config.json`.
- **The tablet host page asks for a key:** use the "Host on a tablet" link from the console or host panel. The key is also in `config.json`.
- **The TV page says "TV link needed":** on the laptop, open `http://localhost:3000/display`. On another device, use the "TV on another device" link from the console or host panel.
- **Start fresh:** start a new run from **Shows & runs**. Old runs stay saved. To remove all of them, delete the `runs/` folder (in your data folder, if you set `dataDir`).
