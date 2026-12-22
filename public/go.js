// A link preview page sends people on to the site, which opens the run, race or year.
var at = location.pathname.match(/(run|race|year)\/[^/]+$/);
if (at) location.replace('/?go=' + at[0].replace(/\.html$/, ''));
