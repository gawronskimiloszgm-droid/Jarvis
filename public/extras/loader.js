// Laduje skrypty rozszerzen SYNCHRONICZNIE (document.write w trakcie
// parsowania strony) - dzieki temu kazdy z nich zdazy sie zarejestrowac w
// JarvisUI, zanim boot() zbuduje dok. Nowa funkcja = nowy plik + wpis tutaj.
(function () {
  const FILES = ['activity', 'system', 'approvals', 'analysis', 'agent_gui', 'productivity', 'voiceux', 'macros', 'mail', 'insights', 'themes', 'remote', 'profiles', 'music', 'media', 'timers', 'home', 'clipboard', 'search', 'shell', 'voicefx', 'greet', 'vision', 'automation', 'wakelogic', 'wakeword', 'hudsfx', 'localvoice', 'holo', 'life', 'toolkit', 'tools', 'widgets2', 'viz', 'palette2', 'holofx', 'modules2', 'desk2', 'mobile2', 'viz2', 'cadlib', 'cadkit', 'phototrace', 'scan3d', 'studiosaf01', 'studiotpl', 'studio', 'gallery', 'handgest', 'graph', 'handui', 'camera', 'more', 'suggest', 'phonecam', 'dataguard', 'pushsub', 'autoengine', 'automations', 'homeasst', 'workshop', 'fitkit', 'fitness', 'hevy', 'kawa', 'workkit', 'workcalc', 'pcplus', 'printq', 'earth', 'wakecall', 'holodesk', 'board'];
  // Normalnie jedna paczka z serwera (server/extras/bundle.js). Gdy jej zabraknie, pojedyncze pliki.
  window.__extrasFallback = () => {
    if (!window.__bundleOk) FILES.forEach((f) => document.write('<script src="/extras/' + f + '.js"><\/script>'));
  };
  document.write('<script src="/extras/bundle.js"><\/script>');
  document.write('<script>window.__extrasFallback()<\/script>');
})();
