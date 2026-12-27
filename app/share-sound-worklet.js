// WASAPI and the AudioContext both run at 48 kHz. A bounded ring absorbs
// Windows pipe jitter. Old samples expire instead of accumulating latency.
class ShareSoundProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(2 * 7680);
    this.writeAt = 0;
    this.available = 0;
    this.playing = false;
    this.port.onmessage = ({ data }) => {
      const samples = new Int16Array(data);
      for (let i = 0; i < samples.length; i++) {
        this.samples[this.writeAt] = samples[i];
        this.writeAt = (this.writeAt + 1) % this.samples.length;
      }
      this.available = Math.min(this.samples.length, this.available + samples.length);
    };
  }
  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (!left || !right) return true;
    if (!this.playing && this.available < 2 * 960) return true;
    this.playing = true;
    const n = Math.min(left.length, this.available / 2);
    let index = (this.writeAt - this.available + this.samples.length) % this.samples.length;
    for (let i = 0; i < n; i++) {
      left[i] = this.samples[index] / 32768;
      right[i] = this.samples[index + 1] / 32768;
      index = (index + 2) % this.samples.length;
    }
    this.available -= n * 2;
    if (n < left.length) this.playing = false;
    return true;
  }
}
registerProcessor('turkcord-share-sound', ShareSoundProcessor);
