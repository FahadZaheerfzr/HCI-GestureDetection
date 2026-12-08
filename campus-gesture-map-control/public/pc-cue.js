export function createPcCue() {
  const audio = new Audio('/public-cue.wav');
  audio.preload = 'auto';

  return {
    prime() {
      // Start camera is a real click, so prime this same player during that interaction.
      audio.muted = true;
      audio.play().then(() => {
        if (audio.muted) audio.pause();
      }).catch(() => {}).finally(() => { audio.muted = false; });
    },
    async play() {
      audio.muted = false;
      audio.currentTime = 0;
      await audio.play();
    },
  };
}
