
window.MediaEngine = {
  createSilenceBuffer: function(ctx, duration) {
    var frames = Math.max(1, Math.ceil(ctx.sampleRate * duration) || 1);
    return ctx.createBuffer(1, frames, ctx.sampleRate);
  }
};
