// Runs on the audio thread so that a background call keeps applying its input gate.
class MicrophoneProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.settings = processorOptions;
    this.noiseFloor = 0.001;
    this.hold = 0;
    this.gain = 0;
    this.elapsed = 0;
    this.port.onmessage = (event) => Object.assign(this.settings, event.data);
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!input || !output) return true;
    const options = this.settings;
    let energy = 0;
    for (const sample of input) energy += sample * sample;
    const rms = Math.sqrt(energy / input.length);
    // Slowly raise the estimated ambient floor, and follow quieter rooms faster.
    const adaptation = rms < this.noiseFloor ? 0.02 : 0.00015;
    this.noiseFloor += (rms - this.noiseFloor) * adaptation;
    const threshold = options.autoSensitivity
      ? Math.min(0.035, Math.max(0.001, this.noiseFloor * 2))
      : 10 ** (options.sensitivity / 20);
    if (rms >= threshold) this.hold = sampleRate * 0.18;
    this.hold = Math.max(0, this.hold - input.length);
    const open = options.pushToTalk ? options.pressed : options.profile === 'studio' || this.hold > 0;
    const target = !options.muted && open ? options.inputVolume / 100 : 0;
    for (let i = 0; i < input.length; i++) {
      this.gain += (target - this.gain) * 0.025;
      output[i] = Math.max(-1, Math.min(1, input[i] * this.gain));
    }
    this.elapsed += input.length;
    if (this.elapsed >= sampleRate / 20) {
      this.port.postMessage({ level: Math.min(1, rms * this.gain * 3) });
      this.elapsed = 0;
    }
    return true;
  }
}

registerProcessor('signalhouse-microphone', MicrophoneProcessor);
