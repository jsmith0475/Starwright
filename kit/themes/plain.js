// Screen kit theme "Plain": the neutral default. Charcoal ground, bone text, a pale lime accent, square frames
// with a rule along the top, the system's own sans and mono. Chosen to look like nothing in particular: not
// Starwright (slate, teal and amber, rounded), and none of the looks listed in tests/unit/kit_theme.test.js.
export default {
  id: 'plain',
  name: 'Plain',
  color: {
    bg: '#111214', surface: '#191b1f', surfaceRaised: '#22252a', line: '#6b717b', lineFaint: '#2f333a',
    text: '#ece8df', textDim: '#aaa59c', accent: '#bcd76e', onAccent: '#16180f',
    ok: '#78d894', warn: '#f0d864', alert: '#f27a95', info: '#aab4f4', focus: '#f4f1b0',
    globeLine: '#7d838c', globeLimb: '#d9d4c9', globeFill: '#15171a', orbit: '#bcd76e',
  },
  font: {
    body: '-apple-system, "Helvetica Neue", Arial, sans-serif',
    display: '-apple-system, "Helvetica Neue", Arial, sans-serif',
    mono: 'ui-monospace, Menlo, "DejaVu Sans Mono", monospace',
    size: 14, scale: 1.2, weightBody: 400, weightDisplay: 600, labelCase: 'none', labelTracking: 0.01,
  },
  line: { hair: 1, thin: 1, bold: 2, dash: [4, 3] },
  shape: { radius: 0, corner: 'square', panelBorder: 'top', density: 'regular' },
  motion: { fast: 90, slow: 220, easing: 'ease-out' },
  globe: { graticule: 15, style: 'lines', fill: true },
  wording: {
    'console.title': 'Operations', 'console.clock': 'Time', 'console.schedule': 'Departures', 'console.sites': 'Sites',
    'console.map': 'Map', 'console.log': 'Log', 'console.detail': 'Details', 'console.hold': 'Hold', 'console.release': 'Release hold',
    'console.next': 'Next', 'console.prev': 'Previous', 'console.zoomIn': 'Zoom in', 'console.zoomOut': 'Zoom out',
    'console.help': 'Keys', 'console.theme': 'Theme', 'console.empty': 'Nothing selected',
    'sched.vehicle': 'Vehicle', 'sched.site': 'Site', 'sched.window': 'Window', 'sched.status': 'Status', 'sched.berths': 'Seats',
    'status.ready': 'Ready', 'status.hold': 'On hold', 'status.flying': 'In flight', 'status.done': 'Arrived', 'status.scrubbed': 'Scrubbed',
    'file.ref': 'Ref', 'file.source': 'From', 'file.release': 'Release', 'file.date': 'Dated', 'file.pages': 'Page {n} of {total}',
    'file.open': 'Open', 'file.close': 'Close',
    'file.prev': 'Previous page', 'file.next': 'Next page', 'file.list': 'Records',
    'release.open': 'Open', 'release.staff': 'Staff only', 'release.restricted': 'Restricted',
    'person.title': 'Person', 'person.age': 'Age', 'person.trade': 'Trade', 'person.home': 'Home', 'person.household': 'Household',
    'person.berth': 'Seat', 'person.notes': 'Notes', 'person.prev': 'Previous person', 'person.next': 'Next person', 'person.unassigned': 'None yet',
    'person.list': 'People',
    'map.title': 'Map', 'map.sites': 'Sites', 'map.orbits': 'Orbits', 'map.reset': 'Reset view', 'map.lat': 'Lat', 'map.lon': 'Lon',
    'lines.title': 'Line kit',
    'lines.less': 'Less', 'lines.more': 'More',
    'gallery.title': 'Screen kit', 'gallery.screens': 'Screens', 'gallery.fiction': 'Sample data, generated',
  },
};
