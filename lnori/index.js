const BASE_URL = "https://lnori.com";

function decodeEntities(value) {
  return (value || "")
    .replace(/&#(\d+);/g, function (_, code) {
      return String.fromCharCode(parseInt(code, 10));
    })
    .replace(/&#x([0-9a-f]+);/gi, function (_, code) {
      return String.fromCharCode(parseInt(code, 16));
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function cleanHtml(value) {
  return decodeEntities((value || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function absoluteUrl(url) {
  if (!url) return "";
  if (url.indexOf("http://") === 0 || url.indexOf("https://") === 0) return url;
  if (url.indexOf("//") === 0) return "https:" + url;
  return BASE_URL + (url.indexOf("/") === 0 ? url : "/" + url);
}

function extractEpubUrl(html) {
  var match =
    /<a[^>]+id=["']download-epub["'][^>]+href=["']([^"']+)["']/i.exec(html) ||
    /<a[^>]+href=["']([^"']+)["'][^>]+id=["']download-epub["']/i.exec(html);
  return match ? absoluteUrl(decodeEntities(match[1].trim())) : "";
}

function plural(count, word) {
  return count + " " + word + (count === 1 ? "" : "s");
}

// ---------------------------------------------------------------------------
// Library: /library lists every series (~900) as cards carrying title, author,
// first-volume year, volume count, tags and a popularity rank. Home, search and
// browse all work from that one page, like the site's own client-side filters.
// ---------------------------------------------------------------------------

function fetchLibrary() {
  return fetchUrl(BASE_URL + "/library");
}

/** Series cards on /library, in the site's relevance (popularity) order. */
function parseLibraryCards(html) {
  // Plain string scanning: this page is ~1.8 MB, and regexes over all of it
  // are slow in the app's JS engine.
  var OPEN = '<article class="card"';
  var cards = [];
  var start = html.indexOf(OPEN);
  while (start >= 0) {
    var next = html.indexOf(OPEN, start + OPEN.length);
    var end = next >= 0 ? next : html.length;
    var tagEnd = html.indexOf(">", start);
    var hrefAt = html.indexOf('href="/series/', tagEnd);
    if (tagEnd > 0 && hrefAt > 0 && hrefAt < end) {
      var attrs = {};
      var attrRegex = /data-([a-z]+)="([^"]*)"/g;
      var attrText = html.slice(start, tagEnd);
      var m;
      while ((m = attrRegex.exec(attrText)) !== null) attrs[m[1]] = decodeEntities(m[2]);

      var pathStart = hrefAt + 'href="/series/'.length;
      var path = html.slice(pathStart, html.indexOf('"', pathStart)).split(/[?#]/)[0];
      var srcAt = html.indexOf('src="', tagEnd);
      var cover = srcAt > 0 && srcAt < end
        ? html.slice(srcAt + 5, html.indexOf('"', srcAt + 5))
        : "";
      var year = parseInt(attrs.d, 10);
      cards.push({
        id: "series/" + path,
        title: attrs.t || "",
        author: attrs.a || "",
        // 9999 marks an unknown date.
        year: year > 0 && year < 9999 ? year : 0,
        volumes: parseInt(attrs.v, 10) || 0,
        tags: (attrs.tags || "").split(",").map(function (t) {
          return t.trim();
        }).filter(Boolean),
        rank: cards.length,
        cover_url: cover ? absoluteUrl(decodeEntities(cover)) : ""
      });
    }
    start = next;
  }
  return cards;
}

/** What the app shows for a series card, without opening the series page. */
function toResult(card) {
  return {
    id: card.id,
    title: card.title,
    author: card.author || null,
    cover_url: card.cover_url,
    status: plural(card.volumes, "volume"),
    // Volumes are not chapters; leave the count to the series page.
    chapters_count: 0,
    extra: info("Since", card.year || "").concat(info("Tags", card.tags.slice(0, 3).join(", ")))
  };
}

var SORTS = {
  popular: function (a, b) { return a.rank - b.rank; },
  newest: function (a, b) { return (b.year - a.year) || (a.rank - b.rank); },
  oldest: function (a, b) {
    // Unknown years last.
    return ((a.year || 99999) - (b.year || 99999)) || (a.rank - b.rank);
  },
  volumes: function (a, b) { return (b.volumes - a.volumes) || (a.rank - b.rank); },
  title: function (a, b) {
    var x = a.title.toLowerCase(), y = b.title.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
};

/** Volume-count ranges for the "Length" filter, as "min,max" (max 0 = no limit). */
function inLength(card, range) {
  if (!range || range === "any") return true;
  var bounds = range.split(",");
  var min = parseInt(bounds[0], 10) || 0;
  var max = parseInt(bounds[1], 10) || 0;
  return card.volumes >= min && (!max || card.volumes <= max);
}

function hasTags(card, tags) {
  for (var i = 0; i < tags.length; i++) {
    if (card.tags.indexOf(tags[i]) < 0) return false;
  }
  return true;
}

/** Cards matching the browse filters (see metadata.json), sorted. */
function filterCards(cards, filters) {
  filters = filters || {};
  var tags = filters.genres || [];
  var excluded = filters.exclude_genres || [];
  var matches = cards.filter(function (card) {
    if (!hasTags(card, tags)) return false;
    for (var i = 0; i < excluded.length; i++) {
      if (card.tags.indexOf(excluded[i]) >= 0) return false;
    }
    return inLength(card, filters.length);
  });
  return matches.sort(SORTS[filters.sort] || SORTS.popular);
}

var PAGE_SIZE = 50;

function resultsPage(cards, page) {
  var start = ((page || 1) - 1) * PAGE_SIZE;
  return {
    books: cards.slice(start, start + PAGE_SIZE).map(toResult),
    has_next_page: cards.length > start + PAGE_SIZE
  };
}

// --- Home ------------------------------------------------------------------

/** Home sections, each with the browse filters that list it in full ("See more"). */
var HOME_SECTIONS = [
  { title: "Popular Series", layout: "grid", limit: 60, browse: { sort: "popular" } },
  { title: "Recently Started", layout: "horizontal", limit: 24, browse: { sort: "newest" } },
  { title: "Longest Series", layout: "horizontal", limit: 24, browse: { sort: "volumes" } },
  { title: "Standalone Novels", layout: "horizontal", limit: 24, browse: { sort: "popular", length: "1,1" } }
];

function parseHome(html) {
  var cards = parseLibraryCards(html);
  return HOME_SECTIONS.map(function (section) {
    return {
      title: section.title,
      layout: section.layout,
      books: filterCards(cards, section.browse).slice(0, section.limit).map(toResult),
      browse: section.browse
    };
  }).filter(function (section) {
    return section.books.length > 0;
  });
}

function fetchHome() {
  return fetchLibrary();
}

// --- Search & browse -------------------------------------------------------

/** Lowercase words without accents or punctuation: "Re:ZERO" -> "re zero". */
function normalize(text) {
  var value = (text || "").toLowerCase();
  if (value.normalize) value = value.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  return value.replace(/[^a-z0-9぀-ヿ一-鿿]+/g, " ").trim();
}

/**
 * Every query word must appear in the title or author. Titles that start with
 * the query come first, then other title matches, then author-only matches;
 * popularity breaks ties.
 */
function searchCards(cards, keyword) {
  var query = normalize(keyword);
  if (!query) return cards.slice();
  var words = query.split(" ");
  var scored = [];
  cards.forEach(function (card) {
    var title = " " + normalize(card.title) + " ";
    var author = normalize(card.author);
    // Also without spaces, so "rezero" finds "Re:ZERO".
    var haystack = title + author + " " + (title + author).replace(/ /g, "");
    for (var i = 0; i < words.length; i++) {
      if (haystack.indexOf(words[i]) < 0) return;
    }
    var score = 2;
    if (title.indexOf(" " + query) === 0) score = 0;
    else if (title.indexOf(query) >= 0) score = 1;
    scored.push({ card: card, score: score });
  });
  return scored.sort(function (a, b) {
    return (a.score - b.score) || (a.card.rank - b.card.rank);
  }).map(function (entry) {
    return entry.card;
  });
}

function getSearch(keyword, filters, page) {
  return resultsPage(searchCards(parseLibraryCards(fetchLibrary()), keyword), page);
}

function getBrowse(filters, page) {
  return resultsPage(filterCards(parseLibraryCards(fetchLibrary()), filters), page);
}

// --- Details ---------------------------------------------------------------

function extractJsonLd(html) {
  var match = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch (e) {
    return null;
  }
}

function property(data, name) {
  var properties = data && data.additionalProperty;
  if (!properties) return "";
  for (var i = 0; i < properties.length; i++) {
    if (properties[i].name === name) return properties[i].value || "";
  }
  return "";
}

function authorNames(author) {
  if (!author) return "";
  if (author instanceof Array) {
    return author.map(function (item) {
      return typeof item === "string" ? item : (item.name || "");
    }).filter(Boolean).join(", ");
  }
  return typeof author === "string" ? author : (author.name || "");
}

function info(label, value) {
  return value ? [{ label: label, value: String(value) }] : [];
}

/** A series page lists its volumes as schema.org Books in hasPart. */
function isSeriesPage(data) {
  var parts = data.hasPart || [];
  return parts.length > 0 && parts[0]["@type"] === "Book";
}

/**
 * The series cover the page shows. Not the JSON-LD image: that is a wide
 * social-media banner (title and tags beside a small cover), which looks
 * broken cropped to a portrait cover. Its number is the cover's, though.
 */
function seriesCover(html, data) {
  var match = /<figure class="cover-wrap">\s*<img[^>]+src="([^"]+)"/i.exec(html);
  if (match) return absoluteUrl(decodeEntities(match[1]));
  var banner = /\/volume\/(\d+)\.\w+$/.exec(data.image || "");
  return banner ? "https://cdn.lnori.com/cover/" + banner[1] + ".webp" : absoluteUrl(data.image || "");
}

function parseSeriesDetails(html, data) {
  var volumes = (data.hasPart || []).map(function (part, i) {
    var path = (part.url || "").replace(/^https?:\/\/[^/]+\/book\//, "");
    return {
      id: path,
      title: part.name || ("Volume " + (i + 1)),
      date: null,
      order: parseInt(part.position, 10) || (i + 1)
    };
  }).filter(function (volume) {
    return volume.id;
  });

  return {
    title: data.name || "",
    author: authorNames(data.author),
    cover_url: seriesCover(html, data),
    rating: 0,
    status: plural(volumes.length, "volume"),
    chapters_count: volumes.length,
    genres: (data.genre || "").split(",").map(function (g) {
      return g.trim();
    }).filter(Boolean),
    summary: cleanHtml(data.description || ""),
    volumes: volumes
  };
}

function parseBookDetails(html) {
  var data = extractJsonLd(html) || {};
  if (isSeriesPage(data)) return parseSeriesDetails(html, data);
  var title = data.name || "";

  var volumeNumber = property(data, "volume_number");
  var seriesTitle = property(data, "series_title");
  var bookId = property(data, "book_id") || data.id || "";
  var seriesId = property(data, "series_id");
  var downloadUrl = extractEpubUrl(html);
  if (!volumeNumber) {
    var volumeMatch = /(?:,|\s)(?:vol(?:ume)?\.?\s*)(\d+)/i.exec(title);
    if (volumeMatch) volumeNumber = volumeMatch[1];
  }
  var publisher = data.publisher ? (data.publisher.name || data.publisher) : "";

  return {
    title: title,
    author: authorNames(data.author),
    cover_url: absoluteUrl(property(data, "cover_image_url") || data.image || ""),
    rating: 0,
    status: volumeNumber ? "Volume " + parseInt(volumeNumber, 10) : "Published volume",
    chapters_count: readableChapters(data).length,
    genres: [],
    summary: cleanHtml(data.description || ""),
    extra: []
      .concat(info("Series", seriesTitle))
      .concat(info("Publisher", typeof publisher === "string" ? publisher : ""))
      .concat(info("Released", data.datePublished || "")),
    format_hint: "epub",
    series_id: seriesId,
    series_title: seriesTitle,
    volume_number: volumeNumber ? parseInt(volumeNumber, 10) : null,
    book_id: bookId,
    download_url: downloadUrl || null
  };
}

// --- Chapters --------------------------------------------------------------

/**
 * Table-of-contents entries worth listing: not the bare cover or title page.
 * "Insert" is the volume's colour illustrations, so it keeps a clearer name.
 */
function readableChapters(data) {
  var parts = data.hasPart || [];
  var chapters = [];
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    var id = (part.url || "").replace(/^#/, "");
    if (!id) continue;
    var name = (part.name || "").trim();
    if (/^(cover|title page)$/i.test(name)) continue;
    chapters.push({
      id: id,
      title: /^inserts?$/i.test(name) ? "Illustrations" : (name || ("Chapter " + (i + 1))),
      date: null,
      order: chapters.length
    });
  }
  return chapters;
}

function parseChapters(html) {
  var data = extractJsonLd(html) || {};
  if (isSeriesPage(data)) return [];
  return readableChapters(data);
}

/** Index of the opening <section> tag whose id is `id`, or -1. */
function sectionStart(html, id) {
  var escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  var match = new RegExp("<section[^>]+id=[\"']" + escaped + "[\"']", "i").exec(html);
  return match ? match.index : -1;
}

/**
 * Drops what only the website uses: alternative image formats (<source> JXL and
 * AVIF next to every JPEG), blur-placeholder hashes and page separators.
 */
function tidyChapterHtml(html) {
  return html
    .replace(/<hr[^>]*chapter-separator[^>]*>/gi, "")
    .replace(/<source\b[^>]*>/gi, "")
    .replace(/<\/?picture\b[^>]*>/gi, "")
    .replace(/\s(?:th|fetchpriority|decoding|loading)="[^"]*"/gi, "");
}

/**
 * The chapter's HTML: a chapter spans every page section from its own anchor
 * up to the next table-of-contents entry (or the end of the book).
 */
function extractSection(html, chapterId) {
  var start = sectionStart(html, chapterId);
  if (start < 0) return "";

  var parts = (extractJsonLd(html) || {}).hasPart || [];
  var end = -1;
  for (var i = 0; i < parts.length; i++) {
    if ((parts[i].url || "").replace(/^#/, "") !== chapterId) continue;
    for (var j = i + 1; j < parts.length && end <= start; j++) {
      end = sectionStart(html, (parts[j].url || "").replace(/^#/, ""));
    }
    break;
  }
  if (end <= start) end = html.indexOf("</article>", start);
  if (end <= start) end = html.length;

  return tidyChapterHtml(html.slice(start, end));
}

function parseChapterContent(html) {
  var title = "";
  // lnori puts the TOC name in its own heading before the book's markup.
  var titleMatch =
    /<h[1-6][^>]*class="chapter-title"[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(html) ||
    /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(html);
  if (titleMatch) title = cleanHtml(titleMatch[1]);

  var chapterMatch = /<section[^>]+id=["'](page\d+)["']/i.exec(html);
  var content = chapterMatch ? extractSection(html, chapterMatch[1]) : "";
  if (!content) content = tidyChapterHtml(html);

  return {
    title: title,
    content: content
  };
}

// --- Fetching --------------------------------------------------------------

/**
 * Page URL for an id: volumes are "<id>/<slug>" (lnori 404s without the slug),
 * series are "series/<id>/<slug>". Encode each segment, not the slashes.
 */
function bookUrl(bookId) {
  var path = String(bookId).split("/").map(encodeURIComponent).join("/");
  return BASE_URL + (path.indexOf("series/") === 0 ? "/" : "/book/") + path;
}

function fetchBookDetails(bookId) {
  return fetchUrl(bookUrl(bookId));
}

/**
 * Details in one pass. A volume page has no genres, so a volume borrows its
 * series' (usually just opened, so the app has the page cached already).
 */
function getBookDetails(bookId) {
  var html = fetchBookDetails(bookId);
  var details = parseBookDetails(html);
  if (details.volumes || details.genres.length) return details;

  var data = extractJsonLd(html) || {};
  var seriesId = property(data, "series_id");
  var slug = property(data, "series_slug");
  if (!seriesId || !slug) return details;
  try {
    var series = extractJsonLd(fetchUrl(bookUrl("series/" + seriesId + "/" + slug))) || {};
    details.genres = (series.genre || "").split(",").map(function (g) {
      return g.trim();
    }).filter(Boolean);
  } catch (e) {
    // Genres are a nicety; the volume opens without them.
  }
  return details;
}

function fetchChaptersList(bookId, page) {
  return fetchUrl(bookUrl(bookId));
}

function fetchChapterContent(bookId, chapterId) {
  var html = fetchUrl(bookUrl(bookId));
  var content = extractSection(html, chapterId);
  return content || html;
}
