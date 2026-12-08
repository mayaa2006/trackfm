// Uploads arrive already parsed (the local API puts File contents on req.files), so this is a pass-through.
export default function multer() {
  return { array: () => (req, res, next) => next(), single: () => (req, res, next) => next() };
}
multer.memoryStorage = () => ({});
