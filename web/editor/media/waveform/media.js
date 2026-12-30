import { MAWE_I18N } from '../../../shared/editor-i18n.js';
// media: waveform class methods with explicit dependencies.
export function createWaveformModule(dependencies) {
  'use strict';
  const { BROWSER_DECODE_LIMIT, BROWSER_PCM_ESTIMATE_LIMIT, ENCODING, SCHEMA, bytesToBase64, clamp, decodePayload, decodeSpectralPayload, formatCompact, localizedWaveformMessage, peaksRateOf, publishPeakRate, sameSource, sourceForFile, syncSpectralColorToggle } = dependencies;

  /** @param {import('./waveform-types.js').Cue[]} [segments] */
  function trackEndMs(segments) {
    const end = Number(segments?.at(-1)?.end);
    return Number.isFinite(end) ? end : 0;
  }

  class WaveformMethods {


    /** @this {import('./waveform-types.js').WaveformInstance} */
    attachPlayer(player) {
      if (this.player) {
        this.player.removeEventListener('play', this.thumbnailPlayListener);
        this.player.removeEventListener('pause', this.thumbnailPlayListener);
        this.player.removeEventListener('ended', this.thumbnailPlayListener);
        this.player.removeEventListener('timeupdate', this._onPlayerTime);
        this.player.removeEventListener('seeked', this._onPlayerTime);
        this.player.removeEventListener('loadedmetadata', this._onPlayerDuration);
        this.player.removeEventListener('durationchange', this._onPlayerDuration);
        this.player.removeEventListener('emptied', this._onPlayerDuration);
      }
      this.player = player;
      if (this.player) {
        this.player.addEventListener('play', this.thumbnailPlayListener);
        this.player.addEventListener('pause', this.thumbnailPlayListener);
        this.player.addEventListener('ended', this.thumbnailPlayListener);
        this.player.addEventListener('timeupdate', this._onPlayerTime);
        this.player.addEventListener('seeked', this._onPlayerTime);
        this.player.addEventListener('loadedmetadata', this._onPlayerDuration);
        this.player.addEventListener('durationchange', this._onPlayerDuration);
        this.player.addEventListener('emptied', this._onPlayerDuration);
      }
      this._onPlayerDuration();
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    setMediaAvailable(available) {
      const next = Boolean(available);
      if (next === this.mediaAvailable) return;
      this.mediaAvailable = next;
      this.pane.classList.toggle('waveform-media-unavailable', !next);
      if (!this.payload) {
        this.updateTimelineStatus();
        return;
      }
      this.setStatus(next
        ? `${formatCompact(this.payload.duration_ms)} · ${this.payload.peak_count.toLocaleString()} peaks`
        : `${formatCompact(this.payload.duration_ms)} · 缓存波形（未加载媒体）`);
      this.render();
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    setPayload(payload, { render = true, preservePosition = false } = {}) {
      const decoded = decodePayload(payload);
      if (!decoded) {
        this.payload = null;
        this.peaks = null;
        this.updateTimelineStatus();
        if (render) this.render();
        return false;
      }
      const fillingExistingTimeline = (preservePosition || !this.payload) && this.renderedRows.length > 0
        && this.renderedDurationMs === this.durationMs;
      this.payload = payload;
      this.peaks = decoded;
      this.setStatus(this.mediaAvailable
        ? `${formatCompact(payload.duration_ms)} · ${payload.peak_count.toLocaleString()} peaks`
        : `${formatCompact(payload.duration_ms)} · 缓存波形（未加载媒体）`);
      if (!fillingExistingTimeline) this.centerBasicOnCurrentTime();
      if (render) {
        if (fillingExistingTimeline) this.redrawWaveformCanvases();
        else this.render();
      }
      return true;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    getPayload(audioTrack = null) {
      if (audioTrack === null) return this.payload;
      return [this.payload, this.reapeaksPayload].find((payload) =>
        payload && (payload.audio_track ?? 0) === audioTrack
        && Number.isFinite(payload.duration_ms) && payload.duration_ms > 0) || null;
    }

    /** @this {import('./waveform-types.js').WaveformInstance} */
    hasPayloadForFile(file) {
      return sameSource(this.payload?.source, sourceForFile(file));
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    setSpectralPayload(payload, { render = true } = {}) {
      this.spectral = decodeSpectralPayload(payload);
      // Without spectral data the feature is visibly and functionally off.
      // Keep the stored preference intact so a deferred server payload can
      // restore the user's choice when it becomes available.
      syncSpectralColorToggle(
        this.spectralColorToggle,
        this.spectral != null,
        this.settings.spectralColor,
        this.spectralColorBusy,
      );
      if (render) this.render();
      return this.spectral != null;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    setReapeaksWaveform(payload, { render = true } = {}) {
      this.reapeaksPeaks = decodePayload(payload);
      this.reapeaksPayload = this.reapeaksPeaks ? payload : null;
      if (this.reapeaksPayload && !this.payload) {
        this.setPayload(this.reapeaksPayload, { render: false });
      }
      if (render) this.redrawWaveformCanvases();
      return this.reapeaksPayload != null;
    }


    /**
     * 当前真正被绘制的那条波形形状（含缺数据时的回退）。
     *
     * 抽成一个方法是为了让"看到什么就按什么判断"成为结构保证，而不是两处各自
     * 复制一遍判断。音量门限扫描尤其需要它：若固定用自研缓存，用户在 reapeaks
     * 形状上调好的门限就和实际参与判断的包络不是同一条曲线，而且自研链先重采样到
     * 1000 Hz，带限之外的瞬态会被整块削平（实测单样本满幅脉冲 8 个里一个都检不到），
     * 拿它做静音门限会偏激进。
     */
    /** @this {import('./waveform-types.js').WaveformInstance} */
    activeWaveShape(project = null) {
      let base = this.payload, peaks = this.peaks;
      let reapeaks = this.reapeaksPayload, reapeaksPeaks = this.reapeaksPeaks;
      if (project) {
        // Audition swaps only the drawing. Scan the processing track as it
        // exists now (including late canonical peaks), not the preview track.
        const track = project.media_metadata?.selected_audio_track
          ?? project.waveform?.audio_track ?? project.waveform_reapeaks?.audio_track ?? 0;
        const matching = payload => payload && (payload.audio_track ?? 0) === track ? payload : null;
        base = matching(project.waveform);
        reapeaks = matching(project.waveform_reapeaks);
        peaks = base && decodePayload(base);
        reapeaksPeaks = reapeaks && decodePayload(reapeaks);
      }
      const shapeSource = this.options.getWaveShapeSource?.() || 'reapeaks';
      const useReapeaks = reapeaks && reapeaksPeaks && (shapeSource === 'reapeaks' || !base || !peaks);
      const payload = useReapeaks ? reapeaks : base;
      if (!payload) return null;
      return {
        payload,
        peaks: useReapeaks ? reapeaksPeaks : peaks,
        // 两种来源的 bin 宽度不同（自研固定 10 ms，.ReaPeaks 是 sample_rate/division
        // 且多为分数），刻度必须随来源一起切换。
        peaksPerSecond: peaksRateOf(payload),
        peakCount: payload.peak_count,
      };
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    getGapRemoveDetectionData(project = null) {
      const shape = this.activeWaveShape(project);
      if (!shape || !shape.peaks) return null;
      return {
        peaks: shape.peaks,
        peaks_per_second: shape.peaksPerSecond,
        duration_ms: shape.payload.duration_ms,
      };
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    async processFile(file, { isCurrent = () => true } = {}) {
      if (!isCurrent()) return null;
      const signature = sourceForFile(file);
      if (this.payload && sameSource(this.payload.source, signature)) {
        this.setStatus(`使用缓存 · ${this.payload.peak_count.toLocaleString()} peaks`);
        return this.payload;
      }
      this.options.onPayload(null);
      this.setPayload(null);
      if (file.size > BROWSER_DECODE_LIMIT) {
        const message = localizedWaveformMessage(
          '媒体过大，浏览器不会整段解码；请使用 MAW GUI 预生成波形',
          'The media is too large for full browser decoding; use the MAW GUI to pre-generate the waveform',
        );
        this.setStatus(message, 'error');
        throw new Error(message);
      }
      const durationSeconds = await this.waitForPlayerDuration();
      if (!isCurrent()) return null;
      const estimatedPcmBytes = durationSeconds * 48000 * 2 * 4;
      if (durationSeconds > 0 && estimatedPcmBytes > BROWSER_PCM_ESTIMATE_LIMIT) {
        const message = localizedWaveformMessage(
          '音轨较长，浏览器整段解码可能耗尽内存；请使用 MAW GUI 预生成波形',
          'The audio track is long and full browser decoding may exhaust memory; use the MAW GUI to pre-generate the waveform',
        );
        this.setStatus(message, 'error');
        throw new Error(message);
      }
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        const message = localizedWaveformMessage(
          '当前浏览器不支持 Web Audio；请使用 MAW GUI 预生成波形',
          'This browser does not support Web Audio; use the MAW GUI to pre-generate the waveform',
        );
        this.setStatus(message, 'error');
        throw new Error(message);
      }

      this.setStatus(`正在分析波形：${file.name}`, 'busy');
      let context = null;
      try {
        context = new AudioContextClass();
        const bytes = await file.arrayBuffer();
        if (!isCurrent()) return null;
        const buffer = await context.decodeAudioData(bytes);
        if (!isCurrent()) return null;
        const peaksPerSecond = 100;
        const channels = Array.from(
          { length: buffer.numberOfChannels },
          (_, index) => buffer.getChannelData(index),
        );
        const bucketSamples = Math.max(1, Math.round(buffer.sampleRate / peaksPerSecond));
        const peakCount = Math.ceil(buffer.length / bucketSamples);
        const encoded = new Uint8Array(peakCount * 2);
        for (let peakIndex = 0; peakIndex < peakCount; peakIndex++) {
          const start = peakIndex * bucketSamples;
          const end = Math.min(buffer.length, start + bucketSamples);
          const stride = Math.max(1, Math.ceil((end - start) / 96));
          let low = 1;
          let high = -1;
          for (let sample = start; sample < end; sample += stride) {
            for (const channel of channels) {
              const value = channel[sample];
              if (value < low) low = value;
              if (value > high) high = value;
            }
          }
          const lowSigned = clamp(Math.round(low * 127), -127, 127);
          const highSigned = clamp(Math.round(high * 127), -127, 127);
          encoded[peakIndex * 2] = lowSigned & 0xFF;
          encoded[peakIndex * 2 + 1] = highSigned & 0xFF;
          if (peakIndex > 0 && peakIndex % 20000 === 0) {
            this.setStatus(`正在分析波形：${Math.round((peakIndex / peakCount) * 100)}%`, 'busy');
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (!isCurrent()) return null;
          }
        }
        const payload = {
          schema: SCHEMA,
          encoding: ENCODING,
          // 请求密度只是目标值：bin 实际覆盖 bucketSamples 个原生采样，
          // 例如 11025 Hz 下 bucket=110 → 真率 100.227 而非 100。
          peaks_per_second: publishPeakRate(buffer.sampleRate, bucketSamples),
          sample_rate: buffer.sampleRate,
          division: bucketSamples,
          peak_count: peakCount,
          duration_ms: Math.round(buffer.duration * 1000),
          data: bytesToBase64(encoded),
          source: signature,
        };
        this.options.onPayload(payload);
        this.setPayload(payload);
        return payload;
      } catch (error) {
        if (!isCurrent()) return null;
        const detail = error.message || error;
        const message = localizedWaveformMessage(
          `浏览器无法解析音轨：${detail}；请使用 MAW GUI 预生成波形`,
          `The browser could not decode the audio track: ${detail}; use the MAW GUI to pre-generate the waveform`,
        );
        this.setStatus(message, 'error');
        throw new Error(message);
      } finally {
        if (context) {
          try { await context.close(); } catch (_) {}
        }
      }
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    async waitForPlayerDuration() {
      const player = this.player;
      if (!player) return 0;
      if (Number.isFinite(player.duration) && player.duration > 0) {
        return player.duration;
      }
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          player.removeEventListener('loadedmetadata', finish);
          resolve(Number.isFinite(player.duration) ? player.duration : 0);
        };
        const timer = setTimeout(finish, 3000);
        player.addEventListener('loadedmetadata', finish, { once: true });
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    updateTimelineStatus() {
      if (this.payload) return;
      if (this.mediaAvailable) {
        this.setStatus(localizedWaveformMessage('波形暂不可用', 'Waveform unavailable'));
        this.empty.textContent = MAWE_I18N.t('ui.import.media.to.show.the.waveform.for.large.media');
        return;
      }
      this.setStatus(this.durationMs
        ? localizedWaveformMessage('仅字幕时间轴', 'Subtitle-only timeline')
        : localizedWaveformMessage('等待导入字幕或媒体', 'Waiting for subtitles or media'));
      this.empty.textContent = localizedWaveformMessage('导入字幕或媒体后显示时间轴', 'Import subtitles or media to show the timeline');
    }


    get sourceDurationMs() {
      // Accessors cannot declare a JSDoc this parameter. They share the same receiver.
      const waveform = /** @type {import('./waveform-types.js').WaveformInstance} */ (this);
      // Peaks can arrive later or cover a shorter audio track.
      const mediaSeconds = waveform.player?.duration;
      if (Number.isFinite(mediaSeconds) && mediaSeconds > 0) return Math.round(mediaSeconds * 1000);
      const cachedMs = waveform.payload?.duration_ms;
      return Number.isFinite(cachedMs) && cachedMs > 0 ? cachedMs : 0;
    }

    get durationMs() {
      const waveform = /** @type {import('./waveform-types.js').WaveformInstance} */ (this);
      // Hold the visible range stable while a drag mutates the cues in place.
      if (waveform.drag && waveform.renderedDurationMs > 0) return waveform.renderedDurationMs;
      const { options } = waveform;
      const cueEnd = Math.max(0,
        trackEndMs(options.getSegments('main')),
        trackEndMs(options.getSegments('overlay')),
        options.multiSubtitleVisible?.() ? trackEndMs(options.getExtensionSegments?.()) : 0,
      );
      const sourceEnd = waveform.sourceDurationMs;
      if (cueEnd <= sourceEnd) return sourceEnd;
      // Leave space after the last cue to drag it right or extend its boundary.
      return Math.ceil(cueEnd / 1000) * 1000 + 1000;
    }

    /** @this {import('./waveform-types.js').WaveformInstance} */
    cueEditLimitMs() {
      const sourceEnd = this.sourceDurationMs;
      return sourceEnd > 0 && this.durationMs === sourceEnd ? sourceEnd : Infinity;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    currentTimeMs() {
      const timelineTimeMs = this.options.getTimelineTimeMs?.();
      if (Number.isFinite(timelineTimeMs)) return Math.round(timelineTimeMs);
      return this.player && Number.isFinite(this.player.currentTime)
        ? Math.round(this.player.currentTime * 1000) : 0;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    centerBasicOnCurrentTime(timeMs = this.currentTimeMs()) {
      const windowMs = this.settings.visibleSeconds * 1000;
      const maxStart = Math.max(0, this.durationMs - windowMs);
      this.basicWindowStartMs = clamp(timeMs - windowMs / 2, 0, maxStart);
    }
  }
  const descriptors = Object.getOwnPropertyDescriptors(WaveformMethods.prototype);
  delete descriptors.constructor;
  return descriptors;
}
