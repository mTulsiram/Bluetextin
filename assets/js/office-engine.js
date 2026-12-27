
window.OfficeEngine = {
  diffText: function(a, b) {
    // Basic character-level differences array
    return {
      added: Math.max(0, b.length - a.length),
      removed: Math.max(0, a.length - b.length),
      same: a === b
    };
  }
};
