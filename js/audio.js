(function (global) {
  'use strict';

  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.ambientOn = true;
      this._ambientGain = null;
      this._ambientStarted = false;
      this._lastScrapeAt = 0;
      this._lastPlayAt = {};

      // Cleanly suspend audio when app goes to background on mobile to prevent glitches/drain
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (!this.ctx) return;
          if (document.hidden) {
            if (this.ctx.state === 'running') {
              this.ctx.suspend().catch(() => {});
            }
          } else if (!this.muted) {
            if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
              this.ctx.resume().catch(() => {});
            }
          }
        });
      }
    }

    unlock() {
      try {
        if (!this.ctx) {
          const AudioCtx = global.AudioContext || global.webkitAudioContext;
          if (!AudioCtx) return;
          this.ctx = new AudioCtx();
        }
        if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
          this.ctx.resume().catch(() => {});
        }
        if (this.ambientOn && !this.muted && !this._ambientStarted) {
          this._startAmbient();
        }
        this._syncAmbientGain();
      } catch (e) {
        // Ignore audio hardware init errors on restricted mobile WebViews
      }
    }

    setMuted(flag) {
      this.muted = !!flag;
      this._syncAmbientGain();
    }

    setAmbient(flag) {
      this.ambientOn = !!flag;
      if (this.ambientOn && !this.muted && this.ctx && !this._ambientStarted) {
        this._startAmbient();
      }
      this._syncAmbientGain();
    }

    _syncAmbientGain() {
      if (!this._ambientGain || !this.ctx) return;
      try {
        const target = (!this.muted && this.ambientOn) ? 0.045 : 0.0;
        this._ambientGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.15);
      } catch (e) {
        // Ignore
      }
    }

    _startAmbient() {
      if (!this.ctx || this._ambientStarted) return;
      this._ambientStarted = true;
      try {
        const sampleRate = this.ctx.sampleRate;
        const len = sampleRate * 2;
        const buf = this.ctx.createBuffer(1, len, sampleRate);
        const data = buf.getChannelData(0);
        let lastOut = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          data[i] = (lastOut + 0.03 * white) / 1.03;
          lastOut = data[i];
          data[i] *= 2.4;
        }

        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 340;

        const gain = this.ctx.createGain();
        gain.gain.value = this.muted || !this.ambientOn ? 0 : 0.045;

        src.connect(filter);
        filter.connect(gain);
        gain.connect(this.ctx.destination);
        src.start();
        this._ambientGain = gain;
      } catch (e) {
        this._ambientStarted = false;
      }
    }

    play(name) {
      if (this.muted || (typeof document !== 'undefined' && document.hidden)) return;
      this.unlock();
      if (!this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;

      // Per-sound micro-throttle to avoid mobile WebAudio distortion when many events fire
      const minGap = name === 'scrape' ? 0.09 : 0.04;
      if (this._lastPlayAt[name] && (now - this._lastPlayAt[name]) < minGap) return;
      this._lastPlayAt[name] = now;

      try {
        if (name === 'bubble') {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'sine';
          const base = 360 + Math.random() * 140;
          osc.frequency.setValueAtTime(base, now);
          osc.frequency.exponentialRampToValueAtTime(base * 1.9, now + 0.09);
          g.gain.setValueAtTime(0.08, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(now);
          osc.stop(now + 0.12);
        } else if (name === 'feed') {
          for (let i = 0; i < 3; i++) {
            const t = now + i * 0.045;
            const osc = this.ctx.createOscillator();
            const g = this.ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(620 + Math.random() * 240, t);
            osc.frequency.exponentialRampToValueAtTime(320, t + 0.06);
            g.gain.setValueAtTime(0.06, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
            osc.connect(g);
            g.connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.08);
          }
        } else if (name === 'splash') {
          const dur = 0.32;
          const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < ch.length; i++) {
            ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.45));
          }
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          const bp = this.ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(750, now);
          bp.Q.value = 1.2;
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.13, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + dur);
          src.connect(bp);
          bp.connect(g);
          g.connect(this.ctx.destination);
          src.start(now);
        } else if (name === 'lunge') {
          const dur = 0.22;
          const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < ch.length; i++) {
            ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.35));
          }
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          const lp = this.ctx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.setValueAtTime(480, now);
          lp.frequency.exponentialRampToValueAtTime(140, now + dur);
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.16, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + dur);
          src.connect(lp);
          lp.connect(g);
          g.connect(this.ctx.destination);
          src.start(now);
        } else if (name === 'snap') {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(1850, now);
          osc.frequency.exponentialRampToValueAtTime(190, now + 0.055);
          g.gain.setValueAtTime(0.14, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(now);
          osc.stop(now + 0.07);
        } else if (name === 'scrape') {
          const dur = 0.07;
          const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < ch.length; i++) {
            ch[i] = (Math.random() * 2 - 1) * 0.45;
          }
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          const hp = this.ctx.createBiquadFilter();
          hp.type = 'bandpass';
          hp.frequency.value = 1600;
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.055, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + dur);
          src.connect(hp);
          hp.connect(g);
          g.connect(this.ctx.destination);
          src.start(now);
        } else if (name === 'tap') {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(980, now);
          osc.frequency.exponentialRampToValueAtTime(420, now + 0.06);
          g.gain.setValueAtTime(0.07, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
          osc.connect(g);
          g.connect(this.ctx.destination);
          osc.start(now);
          osc.stop(now + 0.08);
        } else if (name === 'chime') {
          [523.25, 659.25, 783.99].forEach((freq, idx) => {
            const t = now + idx * 0.08;
            const osc = this.ctx.createOscillator();
            const g = this.ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, t);
            g.gain.setValueAtTime(0.06, t);
            g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
            osc.connect(g);
            g.connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.44);
          });
        }
      } catch (e) {
        // Ignore transient audio playback errors
      }
    }
  }

  global.SoundEngine = SoundEngine;
})(window);
