# Genre Flip

An installable web app that remixes a song you upload into another genre, using Stability AI's official Audio-to-Audio API.

Live app: https://lensalove13-create.github.io/genre-remix-app/

## Install it

- **iPhone:** open the link in Safari, tap Share, then Add to Home Screen.
- **Android:** open it in Chrome, tap the menu, then Install app.
- **Computer:** open it in Chrome or Edge and use the install icon in the address bar.

The app works offline for the screens themselves. Remixing needs an internet connection.

## Set up your Stability key

1. Create a free account at [platform.stability.ai](https://platform.stability.ai/).
2. Copy an API key from [your keys page](https://platform.stability.ai/account/keys).
3. In Genre Flip, open Settings and paste the key. It is stored only in your browser, not in this repository.

New accounts usually get a few free credits (enough for about 3 remixes). After that, a successful remix costs 8 credits, which is about **$0.08**. Failed remixes, including rejected copyrighted tracks, are not billed.

## What you can upload

Upload an MP3 or WAV that **you made, own, or have a license to use**. Commercial or copyrighted tracks you do not have rights to will be rejected. Clips must be between 6 seconds and about 6 minutes 20 seconds. Shorter clips are padded with silence. Files over about 90 MB are not accepted.

## Privacy

Your API key and recent remixes stay on this device (localStorage and IndexedDB). Nothing is committed to GitHub.

## Local use

This is a static app with no build step. Open `index.html` from any static file server, or use GitHub Pages as above.
