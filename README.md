# WebP Image + Video Compressor

A modern, production-oriented web app to compress images and videos with minimal perceptual quality loss.

## Stack
- Frontend: HTML5 + CSS + Vanilla JavaScript
- Backend: Node.js + Express
- Image compression: `sharp` (WebP output)
- Video compression: `fluent-ffmpeg` + `ffmpeg` (WebM VP9 or animated WebP)

## Features
- Drag-and-drop + file picker upload
- Type support: JPG/JPEG/PNG/WebP/MP4/MOV
- Client-side size checks (25MB image, 500MB video)
- Async compression jobs with polling-based progress UI
- Side-by-side before/after preview
- Compression stats and savings percentage
- Download per file or all compressed files as ZIP
- Dark mode toggle
- Advanced settings (preset, quality, CRF, EXIF, downscale, audio bitrate)
- Security: filename sanitization, strict mime filtering, rate limiting

## Folder Structure
```
/client
  index.html
  script.js
  styles.css
/server
  server.js
  /tmp/uploads
  /tmp/output
.env.example
package.json
```

## Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy env file:
   ```bash
   cp .env.example .env
   ```
3. Start server:
   ```bash
   npm run dev
   ```
4. Open:
   - `http://localhost:3000`

## ffmpeg Installation

### Ubuntu / Debian
```bash
sudo apt update && sudo apt install -y ffmpeg
```

### macOS (Homebrew)
```bash
brew install ffmpeg
```

### Windows (Chocolatey)
```bash
choco install ffmpeg
```

If ffmpeg is installed outside PATH, set `FFMPEG_PATH` in `.env`.

## Deployment (Render / Vercel)

### Render (recommended for ffmpeg)
1. Create a new Web Service from this repo.
2. Set build command: `npm install`
3. Set start command: `npm start`
4. Add env vars from `.env.example`.
5. Ensure ffmpeg is available in runtime image (Render native environment usually supports apt packages via Docker/custom image).

### Vercel
Vercel serverless functions are not ideal for heavy media processing and large files. Use Vercel only with:
- A separate media-processing backend (Render/Fly.io/EC2)
- Or small file workloads and strict time limits

## Production Notes
- Move `server/tmp` to object storage for horizontal scaling
- Add auth if public usage is expected
- Consider background queue (BullMQ + Redis) for very large jobs
