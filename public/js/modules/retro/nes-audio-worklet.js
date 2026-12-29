/* ==========================================================================
   NEON RETRO POD // NES AudioWorkletProcessor（安全上下文低延迟音频线程）
   ========================================================================== */

class NesRingAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 8192;
    this.mask = this.capacity - 1;
    this.leftBuf = new Float32Array(this.capacity);
    this.rightBuf = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.lastL = 0;
    this.lastR = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'reset') {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.lastL = 0;
        this.lastR = 0;
        return;
      }
      if (msg.type === 'samples' && msg.left && msg.right) {
        const lArr = msg.left;
        const rArr = msg.right;
        const len = Math.min(lArr.length, rArr.length);
        for (let i = 0; i < len; i += 1) {
          const nextWrite = (this.writeIdx + 1) & this.mask;
          if (nextWrite === this.readIdx) {
            this.readIdx = (this.readIdx + 1) & this.mask;
          }
          this.leftBuf[this.writeIdx] = lArr[i];
          this.rightBuf[this.writeIdx] = rArr[i];
          this.writeIdx = nextWrite;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || !output.length) return true;
    const outL = output[0];
    const outR = output[1] || output[0];
    const len = outL.length;

    for (let i = 0; i < len; i += 1) {
      if (this.readIdx !== this.writeIdx) {
        const l = this.leftBuf[this.readIdx];
        const r = this.rightBuf[this.readIdx];
        this.readIdx = (this.readIdx + 1) & this.mask;
        this.lastL = l;
        this.lastR = r;
        outL[i] = l;
        outR[i] = r;
      } else {
        // 轻度欠载时衰减到 0，消除爆音
        this.lastL *= 0.92;
        this.lastR *= 0.92;
        outL[i] = this.lastL;
        outR[i] = this.lastR;
      }
    }
    return true;
  }
}

registerProcessor('nes-ring-audio', NesRingAudioProcessor);
