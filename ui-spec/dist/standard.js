/* =====================================================================
   Helpers for the Home UI/UX Standard v3 reference pages.
   Plain JavaScript, no framework. Each helper returns an HTML or SVG
   string built from token-driven CSS classes in standard.css.
   ===================================================================== */
(function () {
  "use strict";

  /* ---- Icon paths, drawn on a 24 by 24 grid with round strokes ---- */
  var iconPaths = {
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
    battery: '<rect x="3" y="7" width="16" height="10" rx="2"/><path d="M21 11v2M7 10v4M10 10v4"/>',
    camera: '<rect x="3" y="7" width="13" height="10" rx="2"/><path d="M16 11l5-3v8l-5-3"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    thermometer: '<path d="M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0z"/>',
    fan: '<circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7s3 4-2 7M14 12c4 0 7 1 7 4s-4 3-7-2M12 14c0 4-1 7-4 7s-3-4 2-7M10 12c-4 0-7-1-7-4s4-3 7 2"/>',
    pool: '<path d="M3 16c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 6 0M3 20c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 6 0M8 13V5a2 2 0 0 1 4 0M16 13V5"/>',
    light: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z"/>',
    garage: '<path d="M3 21V9l9-6 9 6v12M7 21v-8h10v8M7 16h10"/>',
    pulse: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
    check: '<path d="M5 12l5 5L20 7"/>',
    alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    drop: '<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z"/>'
  };

  /** Returns an inline SVG icon by name. */
  function icon(name) {
    return '<svg class="ui-svg" viewBox="0 0 24 24" aria-hidden="true">' + (iconPaths[name] || "") + "</svg>";
  }

  /** Returns an icon tile. options: { variant: "solid" | "accent" | "caution" | "fault", small: boolean } */
  function iconTile(name, options) {
    var settings = options || {};
    var classes = "ui-icon" + (settings.variant ? " ui-icon--" + settings.variant : "") + (settings.small ? " ui-icon--small" : "");
    return '<span class="' + classes + '">' + icon(name) + "</span>";
  }

  /** Sparkline path with the lowest and highest points marked. values: array of numbers. */
  function sparkline(values) {
    var width = 72, height = 24, padding = 3;
    var minimum = Math.min.apply(null, values), maximum = Math.max.apply(null, values);
    var range = maximum - minimum || 1;
    var points = values.map(function (value, index) {
      var x = padding + index * (width - padding * 2) / (values.length - 1);
      var y = height - padding - (value - minimum) / range * (height - padding * 2);
      return [x, y];
    });
    var path = points.map(function (point, index) { return (index ? "L" : "M") + point[0].toFixed(1) + " " + point[1].toFixed(1); }).join(" ");
    var lowestPoint = points[values.indexOf(minimum)], highestPoint = points[values.indexOf(maximum)];
    return '<svg class="ui-spark" viewBox="0 0 ' + width + " " + height + '" aria-hidden="true"><path d="' + path + '"/>' +
      '<circle cx="' + lowestPoint[0] + '" cy="' + lowestPoint[1] + '" r="2.5"/><circle cx="' + highestPoint[0] + '" cy="' + highestPoint[1] + '" r="2.5"/></svg>';
  }

  /** A 270 degree arc meter. value and threshold are 0 to 100. */
  function arcMeter(value, threshold) {
    var centerX = 80, centerY = 72, radius = 56, startAngle = 135, sweep = 270;
    function pointAt(percent) {
      var angle = (startAngle + sweep * percent / 100) * Math.PI / 180;
      return [centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle)];
    }
    function arcPath(fromPercent, toPercent) {
      var start = pointAt(fromPercent), end = pointAt(toPercent);
      var largeArc = (toPercent - fromPercent) * sweep / 100 > 180 ? 1 : 0;
      return "M" + start[0].toFixed(1) + " " + start[1].toFixed(1) + " A" + radius + " " + radius + " 0 " + largeArc + " 1 " + end[0].toFixed(1) + " " + end[1].toFixed(1);
    }
    var safeValue = Math.max(0.5, Math.min(100, value));
    var markInner = pointAt(threshold), angle = (startAngle + sweep * threshold / 100) * Math.PI / 180;
    var markOuterX = centerX + (radius + 10) * Math.cos(angle), markOuterY = centerY + (radius + 10) * Math.sin(angle);
    var markInnerX = centerX + (radius - 10) * Math.cos(angle), markInnerY = centerY + (radius - 10) * Math.sin(angle);
    return '<svg viewBox="0 0 160 132" aria-hidden="true"><path class="ui-arc__track" d="' + arcPath(0, 100) + '"/>' +
      '<path class="ui-arc__fill" d="' + arcPath(0, safeValue) + '"/>' +
      '<line class="ui-arc__mark" x1="' + markInnerX.toFixed(1) + '" y1="' + markInnerY.toFixed(1) + '" x2="' + markOuterX.toFixed(1) + '" y2="' + markOuterY.toFixed(1) + '"/></svg>';
  }

  /** A flat, layered camera scene drawn from a seed so each camera looks different. */
  function cameraScene(seed, night) {
    var state = seed;
    function random() { state = state * 16807 % 2147483647; return state / 2147483647; }
    var sky = night ? "#1c2230" : "#9fb4c8", far = night ? "#262d3b" : "#7d93a6", near = night ? "#20252e" : "#5d6b5a", groundColour = night ? "#191c21" : "#4b5547";
    var shapes = '<rect width="300" height="170" fill="' + sky + '"/>';
    for (var index = 0; index < 6; index++) {
      var width = 30 + random() * 70, height = 30 + random() * 50;
      shapes += '<rect x="' + (random() * 260).toFixed(0) + '" y="' + (110 - height).toFixed(0) + '" width="' + width.toFixed(0) + '" height="' + height.toFixed(0) + '" rx="4" fill="' + far + '"/>';
    }
    shapes += '<path d="M0 110 Q 75 ' + (92 + random() * 12).toFixed(0) + ' 150 108 T 300 104 V170 H0z" fill="' + near + '"/>';
    shapes += '<rect y="138" width="300" height="32" fill="' + groundColour + '"/>';
    if (night) { shapes += '<circle cx="' + (40 + random() * 220).toFixed(0) + '" cy="56" r="6" fill="#e9edf3"/>'; }
    return '<svg viewBox="0 0 300 170" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' + shapes + "</svg>";
  }

  /** A 24 hour tick strip. pattern: 24 characters, "." ok, "c" caution, "f" fault, "_" no data. */
  function tickStrip(pattern) {
    var classByLetter = { ".": "", c: "is-caution", f: "is-fault", _: "is-empty" };
    return '<div class="ui-ticks">' + pattern.split("").map(function (letter, hour) {
      return '<i class="' + (classByLetter[letter] || "") + '" data-hour="' + hour + '"></i>';
    }).join("") + "</div>";
  }

  /** Escapes text for safe insertion into HTML strings. */
  function escapeText(text) {
    return String(text).replace(/[&<>"']/g, function (character) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character];
    });
  }

  window.UIStandard = {
    icon: icon,
    iconTile: iconTile,
    sparkline: sparkline,
    arcMeter: arcMeter,
    cameraScene: cameraScene,
    tickStrip: tickStrip,
    escapeText: escapeText
  };
})();
