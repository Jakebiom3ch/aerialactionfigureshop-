const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const CLOUDINARY_ENABLED = !!(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);

let cloudinary = null;
if (CLOUDINARY_ENABLED) {
  cloudinary = require('cloudinary').v2;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

function fileFilter(req, file, cb) {
  if (ALLOWED_MIME_EXT[file.mimetype]) {
    cb(null, true);
  } else {
    cb(new Error('Only JPEG, PNG, and WEBP images are allowed'));
  }
}

const storage = CLOUDINARY_ENABLED
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (req, file, cb) => cb(null, UPLOAD_DIR),
      filename: (req, file, cb) => {
        const ext = ALLOWED_MIME_EXT[file.mimetype] || '';
        const randomName = crypto.randomBytes(16).toString('hex');
        cb(null, `${randomName}${ext}`);
      },
    });

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});

function uploadBufferToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({ resource_type: 'image' }, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
    stream.end(buffer);
  });
}

// Given a req that has already passed through `upload.single('image')`,
// resolves to the value that should be stored in the DB's image_path column:
// - Cloudinary mode: the full secure_url for the uploaded image (or null if no file).
// - Local mode: the generated local filename (or null if no file), unchanged from before.
async function resolveImagePath(req) {
  if (!req.file) return null;
  if (CLOUDINARY_ENABLED) {
    const result = await uploadBufferToCloudinary(req.file.buffer);
    return result.secure_url;
  }
  return req.file.filename;
}

// Given a req that has already passed through `upload.array(fieldName, N)`,
// resolves to an array of values (in upload order) to store per-image —
// same Cloudinary-URL-or-local-filename logic as resolveImagePath, for each file.
async function resolveImagePaths(req) {
  const files = req.files || [];
  if (files.length === 0) return [];
  if (CLOUDINARY_ENABLED) {
    const results = await Promise.all(files.map((file) => uploadBufferToCloudinary(file.buffer)));
    return results.map((r) => r.secure_url);
  }
  return files.map((file) => file.filename);
}

module.exports = { upload, UPLOAD_DIR, CLOUDINARY_ENABLED, resolveImagePath, resolveImagePaths };
