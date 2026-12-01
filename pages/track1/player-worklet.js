class SynchronizedPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.fade = Math.max(1, Math.round(sampleRate * 0.005));
    this.buffers = [];
    this.generation = 0;
    this.reportAt = 0;
    this.port.onmessage = ({ data }) => this.command(data);
  }

  command(message) {
    if (message.type === 'load') {
      this.generation = message.generation;
      this.buffers = message.buffers;
      this.length = this.buffers[0]?.length ?? 0;
      this.position = 0;
      this.variant = 0;
      this.playing = false;
      this.loop = null;
      this.audition = this.buffers.map(() => 0);
      this.gains = this.buffers.map((_, index) => Number(index === 0));
      this.from = this.gains.slice();
      this.transition = this.fade;
      this.report();
      return;
    }
    if (!this.length || this.generation !== message.generation) return;
    if (message.type === 'play') {
      if (this.variant !== message.variant) {
        this.from = this.gains.slice();
        this.transition = this.playing ? 0 : this.fade;
        this.variant = message.variant;
        if (!this.playing) this.gains = this.gains.map((_, index) => Number(index === this.variant));
      }
      if (this.position >= this.length) this.position = 0;
      this.playing = true;
    } else if (message.type === 'pause') {
      this.playing = false;
    } else if (message.type === 'seek') {
      this.position = Math.max(0, Math.min(this.length, Math.round(message.seconds * sampleRate)));
    } else if (message.type === 'loop') {
      this.loop = message.enabled ? [Math.round(message.start * sampleRate),
        Math.min(this.length, Math.round(message.end * sampleRate))] : null;
    }
    this.report();
  }

  report() {
    this.port.postMessage({ generation: this.generation, seconds: this.position / sampleRate, variant: this.variant,
      playing: this.playing, heard: this.audition.map((frames) => frames >= sampleRate * 0.5) });
  }

  ramp(frame) {
    return (1 - Math.cos(Math.PI * Math.min(1, frame / this.fade))) / 2;
  }

  process(_, outputs) {
    const channel = outputs[0][0];
    channel.fill(0);
    if (!this.playing) return true;
    for (let index = 0; index < channel.length; index += 1) {
      if (this.loop && (this.position < this.loop[0] || this.position >= this.loop[1])) this.position = this.loop[0];
      if (this.position >= this.length) {
        this.playing = false;
        this.report();
        break;
      }
      if (this.transition < this.fade) {
        const fraction = this.ramp(++this.transition);
        for (let source = 0; source < this.gains.length; source += 1) {
          this.gains[source] = (1 - fraction) * this.from[source] + fraction * Number(source === this.variant);
        }
      }
      let out = 0;
      for (let source = 0; source < this.gains.length; source += 1) {
        if (this.gains[source] !== 0) out += this.gains[source] * this.buffers[source][this.position];
      }
      if (this.loop) out *= this.ramp(this.position - this.loop[0]) * this.ramp(this.loop[1] - this.position - 1);
      channel[index] = out;
      this.position += 1;
      this.audition[this.variant] += 1;
    }
    if (currentFrame >= this.reportAt) {
      this.reportAt = currentFrame + sampleRate / 20;
      this.report();
    }
    return true;
  }
}

registerProcessor('synchronized-player', SynchronizedPlayer);
