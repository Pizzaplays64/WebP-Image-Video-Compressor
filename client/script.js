const state = {
  files: [],
  jobId: null,
  pollingId: null
};

const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const chooseBtn = document.getElementById('chooseBtn');
const previewGrid = document.getElementById('previewGrid');
const compressBtn = document.getElementById('compressBtn');
const progressBar = document.getElementById('progressBar');
const statusText = document.getElementById('statusText');
const resultList = document.getElementById('resultList');
const zipDownload = document.getElementById('zipDownload');
const themeToggle = document.getElementById('themeToggle');
const advancedToggle = document.getElementById('advancedToggle');
const advancedSettings = document.getElementById('advancedSettings');
const imageQuality = document.getElementById('imageQuality');
const qualityValue = document.getElementById('qualityValue');
const crf = document.getElementById('crf');
const crfValue = document.getElementById('crfValue');

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp'];
const VIDEO_EXT = ['mp4', 'mov'];

const bytes = (num) => {
  if (num < 1024) return `${num} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = num / 1024;
  let i = 0;
  while (size > 1024 && i < units.length - 1) {
    size /= 1024;
    i += 1;
  }
  return `${size.toFixed(2)} ${units[i]}`;
};

const validFile = (file) => {
  const ext = file.name.split('.').pop().toLowerCase();
  if (![...IMAGE_EXT, ...VIDEO_EXT].includes(ext)) {
    return 'Unsupported file type';
  }
  if (IMAGE_EXT.includes(ext) && file.size > 25 * 1024 * 1024) {
    return 'Image exceeds 25MB limit';
  }
  if (VIDEO_EXT.includes(ext) && file.size > 500 * 1024 * 1024) {
    return 'Video exceeds 500MB limit';
  }
  return null;
};

const renderPreviews = () => {
  previewGrid.innerHTML = '';
  state.files.forEach((file) => {
    const item = document.createElement('article');
    item.className = 'preview-item';
    const url = URL.createObjectURL(file);

    if (file.type.startsWith('image')) {
      item.innerHTML = `<img src="${url}" alt="${file.name}" /><p>${file.name}<br>${bytes(file.size)}</p>`;
    } else {
      item.innerHTML = `<video src="${url}" muted></video><p>${file.name}<br>${bytes(file.size)}</p>`;
    }

    previewGrid.appendChild(item);
  });

  compressBtn.disabled = state.files.length === 0;
};

const addFiles = (incoming) => {
  const accepted = [];

  [...incoming].forEach((file) => {
    const error = validFile(file);
    if (error) {
      alert(`${file.name}: ${error}`);
      return;
    }
    accepted.push(file);
  });

  state.files = [...state.files, ...accepted];
  renderPreviews();
};

chooseBtn.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (event) => addFiles(event.target.files));

['dragenter', 'dragover'].forEach((evt) => {
  dropZone.addEventListener(evt, (event) => {
    event.preventDefault();
    dropZone.classList.add('dragging');
  });
});
['dragleave', 'drop'].forEach((evt) => {
  dropZone.addEventListener(evt, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
  });
});

dropZone.addEventListener('drop', (event) => {
  addFiles(event.dataTransfer.files);
});

advancedToggle.addEventListener('click', () => {
  advancedSettings.classList.toggle('collapsed');
  advancedToggle.textContent = advancedSettings.classList.contains('collapsed')
    ? 'Advanced Compression Settings ▼'
    : 'Advanced Compression Settings ▲';
});

imageQuality.addEventListener('input', () => (qualityValue.textContent = imageQuality.value));
crf.addEventListener('input', () => (crfValue.textContent = crf.value));

themeToggle.addEventListener('click', () => {
  document.body.classList.toggle('dark');
  localStorage.setItem('theme', document.body.classList.contains('dark') ? 'dark' : 'light');
});

if (localStorage.getItem('theme') === 'dark') {
  document.body.classList.add('dark');
}

const collectOptions = () => ({
  preset: document.getElementById('preset').value,
  imageQuality: Number(imageQuality.value),
  crf: Number(crf.value),
  adaptiveQuality: document.getElementById('adaptiveQuality').checked,
  preserveExif: document.getElementById('preserveExif').checked,
  downscale1080: document.getElementById('downscale1080').checked,
  audioBitrate: document.getElementById('audioBitrate').value,
  preferAnimatedWebp: document.getElementById('preferAnimatedWebp').checked
});

const renderResults = (results) => {
  resultList.innerHTML = '';
  results.forEach((result) => {
    const div = document.createElement('article');
    div.className = 'result-item';

    const original = state.files.find((f) => f.name === result.inputName);
    const originalUrl = original ? URL.createObjectURL(original) : '';

    div.innerHTML = `
      <h3>${result.inputName}</h3>
      <p>Original: ${bytes(result.originalSize)} | Compressed: ${bytes(result.compressedSize)} | Saved: ${result.savedPercent}%</p>
      <a class="primary-btn" href="${result.downloadUrl}">Download ${result.outputFormat.toUpperCase()}</a>
      <div class="side-preview">
        <div>
          <strong>Before</strong>
          ${result.mimeType.startsWith('image')
            ? `<img src="${originalUrl}" alt="Before ${result.inputName}" />`
            : `<video src="${originalUrl}" controls></video>`}
        </div>
        <div>
          <strong>After</strong>
          ${result.outputFormat === 'webm'
            ? `<video src="${result.previewUrl}" controls></video>`
            : `<img src="${result.previewUrl}" alt="After ${result.inputName}" />`}
        </div>
      </div>
    `;

    resultList.appendChild(div);
  });
};

const startPolling = (jobId) => {
  state.pollingId = setInterval(async () => {
    const response = await fetch(`/api/jobs/${jobId}`);
    if (!response.ok) return;
    const job = await response.json();
    progressBar.style.width = `${job.progress || 0}%`;
    statusText.textContent = job.message || job.status;

    if (job.status === 'done') {
      clearInterval(state.pollingId);
      renderResults(job.results || []);
      zipDownload.href = `/api/download-zip/${jobId}`;
      zipDownload.classList.remove('hidden');
    }

    if (job.status === 'error') {
      clearInterval(state.pollingId);
      statusText.textContent = `Error: ${job.error}`;
    }
  }, 1000);
};

compressBtn.addEventListener('click', async () => {
  if (!state.files.length) return;

  compressBtn.disabled = true;
  resultList.innerHTML = '';
  zipDownload.classList.add('hidden');
  progressBar.style.width = '0%';
  statusText.textContent = 'Uploading files...';

  const formData = new FormData();
  state.files.forEach((file) => formData.append('files', file));
  formData.append('options', JSON.stringify(collectOptions()));

  const response = await fetch('/api/compress', {
    method: 'POST',
    body: formData
  });

  const data = await response.json();
  if (!response.ok) {
    statusText.textContent = data.error || 'Compression failed';
    compressBtn.disabled = false;
    return;
  }

  state.jobId = data.jobId;
  statusText.textContent = 'Processing started...';
  startPolling(state.jobId);
  compressBtn.disabled = false;
});
