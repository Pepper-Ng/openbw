// Share the browser's existing archive buffers. Only requested MPQ pages cross into WASM.
export function createPortraitPlayer(assets, instantiateWasm, makeWasi) {
  const status = document.getElementById('portrait-status');
  const image = new ImageData(60, 56);
  let canvas, context;
  const variants = new Map();
  let decoder, loading = false, failed = false;
  let selection = '', order = -1, nextFrame = 0, remaining = 0;

  function fail(error) {
    failed = true;
    status.textContent = `Using static portraits. ${error.message}`;
    console.warn('Portrait playback unavailable', error);
  }

  async function load() {
    loading = true;
    let memory;
    const { instance } = await instantiateWasm('portraits.wasm', {
      wasi_snapshot_preview1: makeWasi(() => memory),
      env: {
        js_file_size: index => assets[index].length,
        js_read_data(index, dst, offset, length) {
          new Uint8Array(memory.buffer, dst, length).set(assets[index].subarray(offset, offset + length));
        },
      },
    });
    memory = instance.exports.memory;
    instance.exports._initialize();
    instance.exports.portrait_init();
    decoder = instance.exports;
  }

  function start(unit, talking) {
    const key = unit * 2 + Number(talking);
    let variant = variants.get(key) ?? 0;
    let frames = decoder.portrait_start(unit, Number(talking), variant);
    if (!frames && variant) {
      variant = 0;
      frames = decoder.portrait_start(unit, Number(talking), 0);
    }
    if (frames) {
      variants.set(key, variant + 1);
      canvas.dataset.state = talking ? 'responding' : 'idle';
      canvas.dataset.unit = String(unit);
    }
    return frames;
  }

  return {
    reset() { selection = ''; },
    render(target, unit, id, localOrder, talking = null) {
      if (failed) return false;
      if (!decoder) {
        if (!loading) load().catch(fail);
        return false;
      }
      if (canvas !== target) {
        canvas = target;
        context = target.getContext('2d');
        selection = '';
      }
      const now = performance.now();
      const key = `${unit}:${id}:${talking}`;
      const changed = selection !== key || order !== localOrder;
      if (!changed && now < nextFrame) return remaining >= 0;
      selection = key;
      order = localOrder;
      try {
        // The HUD plays a single response. Briefings hold the scripted state across clips.
        if (changed) remaining = 0;
        if (!remaining && (talking ?? changed)) remaining = start(unit, true);
        if (!remaining) remaining = start(unit, false);
        if (!remaining) {
          remaining = -1;
          nextFrame = Infinity;
          return false;
        }
        const ptr = decoder.portrait_next();
        if (!ptr) throw new Error('Unexpected end of portrait clip.');
        image.data.set(new Uint8Array(decoder.memory.buffer, ptr, image.data.length));
        context.putImageData(image, 0, 0);
        remaining--;
        // Rebase after a pause or tab switch instead of decoding a backlog.
        nextFrame = (changed || now - nextFrame >= 100 ? now : nextFrame) + 100;
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },
  };
}
