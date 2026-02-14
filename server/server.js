const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const dotenv = require('dotenv');
const multer = require('multer');
const sharp = require('sharp');
const ffmpeg = require('fluent-ffmpeg');
const rateLimit = require('express-rate-limit');
const { v4: uuidv4 } = require('uuid');
const archiver = require('archiver');

if (process.env.FFMPEG_PATH) {
  ffmpeg.setFfmpegPath(process.env.FFMPEG_PATH);
}

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const ROOT_DIR = path.resolve(__dirname, '..');
const CLIENT_DIR = path.join(ROOT_DIR, 'client');
const TEMP_DIR = path.join(__dirname, 'tmp');
const UPLOAD_DIR = path.join(TEMP_DIR, 'uploads');
const OUTPUT_DIR = path.join(TEMP_DIR, 'output');

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime']);
const ALLOWED_TYPES = new Set([...IMAGE_TYPES, ...VIDEO_TYPES]);

const MAX_IMAGE_SIZE = 25 * 1024 * 1024;
const MAX_VIDEO_SIZE = 500 * 1024 * 1024;

const jobs = new Map();

for (const dir of [TEMP_DIR, UPLOAD_DIR, OUTPUT_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

const sanitizeFileName = (name) =>
  name
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.+/g, '.')
    .slice(0, 120);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests from this IP, please try again later.'
});

app.use(cors());
app.use(limiter);
app.use(express.json({ limit: '2mb' }));
app.use(express.static(CLIENT_DIR));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safe = sanitizeFileName(file.originalname || 'upload');
    cb(null, `${Date.now()}_${uuidv4()}_${safe}`);
  }
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_TYPES.has(file.mimetype)) {
      return cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
    return cb(null, true);
  },
  limits: {
    files: 20,
    fileSize: MAX_VIDEO_SIZE
  }
});

const adaptiveImageQuality = (sizeBytes) => {
  if (sizeBytes <= 2 * 1024 * 1024) return 90;
  if (sizeBytes <= 8 * 1024 * 1024) return 85;
  return 78;
};

const getPresetConfig = (preset = 'balanced') => {
  const presets = {
    max: { imageQuality: 75, videoCrf: 35, audioBitrate: '96k' },
    balanced: { imageQuality: 85, videoCrf: 28, audioBitrate: '112k' },
    nearLossless: { imageQuality: 90, videoCrf: 22, audioBitrate: '128k' }
  };
  return presets[preset] || presets.balanced;
};

const getFileSize = async (filePath) => {
  const stat = await fsp.stat(filePath);
  return stat.size;
};

const updateJob = (jobId, patch) => {
  const prev = jobs.get(jobId);
  if (!prev) return;
  jobs.set(jobId, { ...prev, ...patch, updatedAt: Date.now() });
};

const compressImage = async ({ file, outputPath, options }) => {
  const pipeline = sharp(file.path);
  if (options.preserveExif) {
    pipeline.keepMetadata();
  }

  await pipeline.webp({ quality: options.quality }).toFile(outputPath);
};

const probeDuration = (filePath) =>
  new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, data) => {
      if (err) return reject(err);
      resolve(data.format.duration || 0);
    });
  });

const compressVideo = async ({ jobId, file, outputPath, options }) => {
  const duration = await probeDuration(file.path);
  const asAnimatedWebp = options.preferAnimatedWebp && duration > 0 && duration <= 15;
  const ext = asAnimatedWebp ? '.webp' : '.webm';
  const finalOutput = outputPath.replace(/\.[^.]+$/, ext);

  await new Promise((resolve, reject) => {
    let lastPercent = 0;
    const command = ffmpeg(file.path)
      .on('progress', (progress) => {
        if (typeof progress.percent === 'number') {
          lastPercent = Math.min(99, Math.max(lastPercent, Math.round(progress.percent)));
          updateJob(jobId, {
            progress: Math.min(99, lastPercent),
            message: `Compressing video: ${lastPercent}%`
          });
        }
      })
      .on('error', reject)
      .on('end', resolve);

    if (asAnimatedWebp) {
      command
        .noAudio()
        .outputOptions([
          `-vf ${options.downscale1080 ? 'scale=if(gt(iw,1920),1920,iw):if(gt(ih,1080),1080,ih)' : 'scale=iw:ih'}`,
          '-loop 0',
          '-preset picture',
          `-qscale ${Math.max(1, Math.floor(options.crf / 4))}`
        ])
        .format('webp')
        .save(finalOutput);
    } else {
      const filters = options.downscale1080
        ? ['scale=w=min(1920,iw):h=min(1080,ih):force_original_aspect_ratio=decrease']
        : [];

      command
        .videoCodec('libvpx-vp9')
        .audioCodec('libopus')
        .outputOptions([
          `-crf ${options.crf}`,
          '-b:v 0',
          `-b:a ${options.audioBitrate}`,
          '-deadline good',
          '-cpu-used 1'
        ]);

      if (filters.length) {
        command.videoFilters(filters);
      }

      command
        .format('webm')
        .save(finalOutput);
    }
  });

  return { finalOutput, format: path.extname(finalOutput).replace('.', '') };
};

app.post('/api/compress', upload.array('files', 20), async (req, res) => {
  const files = req.files || [];

  if (!files.length) {
    return res.status(400).json({ error: 'No files were uploaded.' });
  }

  const optionsInput = JSON.parse(req.body.options || '{}');
  const preset = getPresetConfig(optionsInput.preset);

  const options = {
    adaptiveQuality: Boolean(optionsInput.adaptiveQuality),
    preserveExif: Boolean(optionsInput.preserveExif),
    imageQuality: Number(optionsInput.imageQuality || preset.imageQuality || 85),
    crf: Number(optionsInput.crf || preset.videoCrf || 28),
    downscale1080: Boolean(optionsInput.downscale1080),
    audioBitrate: optionsInput.audioBitrate || preset.audioBitrate || '112k',
    preferAnimatedWebp: optionsInput.preferAnimatedWebp !== false
  };

  for (const file of files) {
    if (IMAGE_TYPES.has(file.mimetype) && file.size > MAX_IMAGE_SIZE) {
      return res.status(400).json({ error: `${file.originalname} exceeds image max size (25MB).` });
    }
    if (VIDEO_TYPES.has(file.mimetype) && file.size > MAX_VIDEO_SIZE) {
      return res.status(400).json({ error: `${file.originalname} exceeds video max size (500MB).` });
    }
  }

  const jobId = uuidv4();
  jobs.set(jobId, {
    id: jobId,
    status: 'queued',
    progress: 0,
    results: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    message: 'Job queued'
  });

  const processJob = async () => {
    try {
      updateJob(jobId, { status: 'processing', progress: 3, message: 'Starting compression...' });
      const results = [];

      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const basename = path.parse(file.filename).name;
        const rawOutput = path.join(OUTPUT_DIR, `${basename}.webp`);
        const fileProgressBase = Math.floor((i / files.length) * 100);
        updateJob(jobId, {
          progress: Math.max(5, fileProgressBase),
          message: `Processing ${file.originalname} (${i + 1}/${files.length})`
        });

        let outputPath = rawOutput;
        let outputFormat = 'webp';

        if (IMAGE_TYPES.has(file.mimetype)) {
          const quality = options.adaptiveQuality ? adaptiveImageQuality(file.size) : options.imageQuality;
          await compressImage({
            file,
            outputPath,
            options: {
              quality,
              preserveExif: options.preserveExif
            }
          });
        } else {
          const videoResult = await compressVideo({
            jobId,
            file,
            outputPath,
            options: {
              crf: options.crf,
              downscale1080: options.downscale1080,
              audioBitrate: options.audioBitrate,
              preferAnimatedWebp: options.preferAnimatedWebp
            }
          });
          outputPath = videoResult.finalOutput;
          outputFormat = videoResult.format;
        }

        const originalSize = file.size;
        const compressedSize = await getFileSize(outputPath);
        const savedPercent = Number((((originalSize - compressedSize) / originalSize) * 100).toFixed(2));

        results.push({
          inputName: file.originalname,
          outputName: path.basename(outputPath),
          mimeType: file.mimetype,
          outputFormat,
          originalSize,
          compressedSize,
          savedPercent,
          downloadUrl: `/api/download/${jobId}/${encodeURIComponent(path.basename(outputPath))}`,
          previewUrl: `/api/preview/${jobId}/${encodeURIComponent(path.basename(outputPath))}`
        });

        updateJob(jobId, {
          progress: Math.min(95, Math.round(((i + 1) / files.length) * 95)),
          results,
          message: `Compressed ${i + 1}/${files.length} file(s)`
        });
      }

      updateJob(jobId, {
        status: 'done',
        progress: 100,
        results,
        message: 'Compression completed'
      });
    } catch (err) {
      updateJob(jobId, {
        status: 'error',
        progress: 100,
        error: err.message || 'Compression failed.',
        message: 'Compression failed'
      });
    } finally {
      for (const file of files) {
        fsp.unlink(file.path).catch(() => null);
      }
    }
  };

  processJob();

  return res.status(202).json({ jobId });
});

app.get('/api/jobs/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  return res.json(job);
});

app.get('/api/preview/:jobId/:fileName', async (req, res) => {
  const fileName = sanitizeFileName(req.params.fileName);
  const filePath = path.join(OUTPUT_DIR, fileName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).send('File not found');
  }
  return res.sendFile(filePath);
});

app.get('/api/download/:jobId/:fileName', async (req, res) => {
  const fileName = sanitizeFileName(req.params.fileName);
  const filePath = path.join(OUTPUT_DIR, fileName);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File not found.' });
  }

  return res.download(filePath, fileName);
});

app.get('/api/download-zip/:jobId', async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !job.results?.length) {
    return res.status(404).json({ error: 'No files available for this job.' });
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="compressed-${req.params.jobId}.zip"`);

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', () => {
    res.status(500).end();
  });
  archive.pipe(res);

  for (const item of job.results) {
    const filePath = path.join(OUTPUT_DIR, sanitizeFileName(item.outputName));
    if (fs.existsSync(filePath)) {
      archive.file(filePath, { name: item.outputName });
    }
  }

  archive.finalize();
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(CLIENT_DIR, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running on http://${HOST}:${PORT}`);
});
