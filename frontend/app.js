// Digital Business Card Frontend Logic

// Reference code persistence & immediate URL cleaning
const REF_STORAGE_KEY = 'leben_ref_codes';

function getSavedReferenceCodes() {
    try {
        const val = localStorage.getItem(REF_STORAGE_KEY);
        if (!val) return [];
        return val.split(',').map(s => s.trim()).filter(Boolean);
    } catch (e) {
        return [];
    }
}

function saveReferenceCode(code) {
    if (!code) return;
    try {
        const current = getSavedReferenceCodes();
        if (!current.includes(code)) {
            current.push(code);
            localStorage.setItem(REF_STORAGE_KEY, current.join(','));
        }
    } catch (e) {}
}

function getReferenceHeader() {
    return getSavedReferenceCodes().join(',');
}

function buildApiHeaders(purpose = 'frontend') {
    const headers = {};
    if (purpose) {
        headers['X-Purpose'] = purpose;
    }
    const ref = getReferenceHeader();
    if (ref) {
        headers['X-Reference'] = ref;
    }
    // Admin elevation happens via the HttpOnly session cookie, which the
    // browser attaches to same-origin requests automatically.
    return headers;
}

// Immediate URL check (executes right away on script parse)
(function processReferenceCodeFromURL() {
    try {
        const path = window.location.pathname || '';
        const hash = window.location.hash || '';
        const match = path.match(/~([a-zA-Z0-9_-]+)/) || hash.match(/~([a-zA-Z0-9_-]+)/);
        
        if (match && match[1]) {
            const code = match[1].trim();
            if (code) {
                saveReferenceCode(code);
            }
            
            // Clean URL: remove ~<code_here> and any trailing slash immediately
            let cleanPath = path.replace(/~[a-zA-Z0-9_-]+\/?/, '');
            if (!cleanPath || cleanPath === '') cleanPath = '/';
            
            let cleanHash = hash;
            if (cleanHash.includes('~')) {
                cleanHash = cleanHash.replace(/~[a-zA-Z0-9_-]+\/?/, '');
            }
            
            const cleanUrl = cleanPath + cleanHash + window.location.search;
            try {
                window.history.replaceState(null, '', cleanUrl);
            } catch (e) {
                window.location.replace(cleanUrl);
            }
        }
    } catch (e) {}
})();

// App State
let q = '';
let lang = 'de';
let offset = 0;
const limit = 24;
let loading = false;
let hasMore = true;
let isAdmin = false;
let observer = null;

// Dynamic configuration state
let appConfig = null;
let adminScriptLoaded = false;

// Expose state flags to prevent ReferenceErrors in page-unload listeners
window.isEditing = false;
window.isSettingsEditing = false;
window.monacoLoaded = false;
window.adminScriptLoaded = false;

// Wallpaper collection
const wallpapers = [
    // Leave empty for CSS gradient fallback.
    // If you put absolute paths to wallpaper images here, they will be chosen randomly.
];

// Initialize application on DOM content load
document.addEventListener('DOMContentLoaded', () => {
    // Initialize light/dark theme preference
    initTheme();
    
    // Load dynamic configuration (hero, suggestions, wallpapers)
    loadConfig(() => {
        // Check administrative status
        checkAdminStatus();
        
        // Load initial tiles
        resetAndLoad();
        
        // Setup event handlers
        setupEventHandlers();

        // Handle vanity URL / hashtag routing on initial load
        handleURLRouting();
    });


    // Parallax scroll variable updater (calculates 0 to 1 scrollPercent and scrollY)
    const updateScrollVariables = () => {
        const scrollHeight = document.documentElement.scrollHeight - window.innerHeight;
        const scrollPercent = scrollHeight > 0 ? (window.scrollY / scrollHeight) : 0;
        document.body.style.setProperty('--scroll-percent', scrollPercent);
        document.body.style.setProperty('--scroll-y', `${window.scrollY}px`);
    };

    window.addEventListener('scroll', updateScrollVariables, { passive: true });
    window.addEventListener('resize', updateScrollVariables, { passive: true });
    
    // Initial run to align background
    updateScrollVariables();
});

// Detect browser preferred language, honoring the list of supported_languages and localStorage
function detectLanguage() {
    const savedLang = localStorage.getItem('lang');
    const supportedCodes = appConfig && appConfig.supported_languages ? Object.keys(appConfig.supported_languages) : [];
    
    if (savedLang && supportedCodes.includes(savedLang)) {
        lang = savedLang;
        updateLanguageUI();
        return;
    }

    const browserLang = (navigator.language || navigator.languages[0] || 'de').substring(0, 2).toLowerCase();
    
    if (supportedCodes.length > 0) {
        if (supportedCodes.includes(browserLang)) {
            lang = browserLang;
        } else {
            // Default to first supported language key
            lang = supportedCodes[0];
        }
    } else {
        // Fallback default
        lang = (browserLang === 'en' || browserLang === 'de') ? browserLang : 'de';
    }
    updateLanguageUI();
}

// Update Language specific UI elements
function updateLanguageUI() {
    const textEl = document.getElementById('currentLangText');
    if (textEl) {
        textEl.textContent = lang.toUpperCase();
    }
    
    // Update active class in dropdown items
    document.querySelectorAll('.dropdown-item').forEach(item => {
        if (item.getAttribute('data-lang') === lang) {
            item.classList.add('active');
        } else {
            item.classList.remove('active');
        }
    });
    
    // Localize placeholder texts from config hero section!
    const heroDetails = appConfig && appConfig.hero ? (appConfig.hero[lang] || appConfig.hero['de'] || {}) : {};
    
    const searchInput = document.getElementById('searchInput');
    if (searchInput && heroDetails.searchPlaceholder) {
        searchInput.placeholder = heroDetails.searchPlaceholder;
    }
}

// Render dynamic language dropdown menu
function applyLanguagesConfig() {
    if (!appConfig || !appConfig.supported_languages) return;
    
    const menu = document.getElementById('langDropdownMenu');
    if (!menu) return;
    
    menu.innerHTML = '';
    
    Object.entries(appConfig.supported_languages).forEach(([code, name]) => {
        const btn = document.createElement('button');
        btn.className = 'dropdown-item';
        btn.setAttribute('data-lang', code);
        btn.textContent = name;
        menu.appendChild(btn);
    });
}

// Initialize theme state (dark mode by default, or respect saved preference / preferences media query)
function initTheme() {
    const savedTheme = localStorage.getItem('theme');
    const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
    const btn = document.getElementById('themeToggleBtn');
    
    if (savedTheme === 'light' || (!savedTheme && prefersLight)) {
        document.body.classList.add('light-theme');
        if (btn) btn.innerHTML = '<i class="fa-solid fa-sun"></i>';
    } else {
        document.body.classList.remove('light-theme');
        if (btn) btn.innerHTML = '<i class="fa-solid fa-moon"></i>';
    }
}

// Load dynamic page settings config
function loadConfig(callback) {
    fetch('config.json?v=' + Date.now())
        .then(res => res.json())
        .then(data => {
            appConfig = data;
            
            // Re-initialize wallpapers list
            wallpapers.length = 0;
            if (data.wallpapers && data.wallpapers.length > 0) {
                wallpapers.push(...data.wallpapers);
            }
            
            // Set wallpaper background
            setupWallpaper();
            
            // 1. Detect language (honoring supported_languages in config)
            detectLanguage();
            
            // 2. Render hero title/tagline
            applyHeroConfig();
            
            // 3. Render suggest list
            applySuggestionsConfig();
            
            // 4. Render dynamic language selector
            applyLanguagesConfig();
            
            if (callback) callback();
        })
        .catch(err => {
            console.error("Error loading config.json:", err);
            setupWallpaper();
            detectLanguage(); // Fallback language detection
            if (callback) callback();
        });
}

// Render dynamic hero details
function applyHeroConfig() {
    if (!appConfig || !appConfig.hero) return;
    const heroDetails = appConfig.hero[lang] || appConfig.hero['de'] || {};
    
    const titleEl = document.getElementById('heroTitle');
    const taglineEl = document.getElementById('heroTagline');
    
    if (titleEl) titleEl.textContent = heroDetails.title || 'Björn Eberhardt';
    if (taglineEl) taglineEl.textContent = heroDetails.tagline || 'Leben. Verstehen. Wachsen.';
}

// Render dynamic search suggestions
function applySuggestionsConfig() {
    if (!appConfig || !appConfig.suggestions) return;
    const suggs = appConfig.suggestions[lang] || appConfig.suggestions['de'] || {};
    
    const container = document.getElementById('categorySuggestions');
    if (!container) return;
    container.innerHTML = '';
    
    Object.entries(suggs).forEach(([text, query]) => {
        const pill = document.createElement('span');
        pill.className = 'suggestion-pill';
        pill.setAttribute('data-search', query);
        pill.textContent = `# ${text}`;
        
        pill.addEventListener('click', () => {
            const searchInput = document.getElementById('searchInput');
            searchInput.value = query;
            q = query;
            resetAndLoad();
            
            // Mark pill as active
            document.querySelectorAll('.suggestion-pill').forEach(p => p.classList.remove('active'));
            pill.classList.add('active');
        });
        
        container.appendChild(pill);
    });
}


// Setup background wallpaper
function setupWallpaper() {
    if (wallpapers.length > 0) {
        const randomWallpaper = wallpapers[Math.floor(Math.random() * wallpapers.length)];
        document.body.style.setProperty('--wallpaper-url', `url('${randomWallpaper}')`);
        document.body.classList.add('has-wallpaper');
    } else {
        document.body.style.removeProperty('--wallpaper-url');
        document.body.classList.remove('has-wallpaper');
    }
}

// Reset grid and reload from offset 0
function resetAndLoad() {
    offset = 0;
    hasMore = true;
    const trigger = document.getElementById('loadingTrigger');
    if (trigger) trigger.classList.add('has-more');
    document.getElementById('tilesGrid').innerHTML = '';
    loadMore();
}

// Fetch and append more tiles
function loadMore() {
    if (loading || !hasMore) return;
    
    loading = true;
    const spinner = document.getElementById('loadingSpinner');
    spinner.classList.add('active');
    
    const url = `/api/tiles?q=${encodeURIComponent(q)}&lang=${lang}&offset=${offset}&limit=${limit}`;
    
    fetch(url, { headers: buildApiHeaders() })
        .then(response => {
            if (!response.ok) {
                throw new Error(`API error: ${response.status}`);
            }
            return response.json();
        })
        .then(res => {
            if (res.status === 'success') {
                const tiles = res.tiles;
                const grid = document.getElementById('tilesGrid');
                
                tiles.forEach(tile => {
                    grid.appendChild(createTileElement(tile));
                });
                
                if (tiles.length < limit) {
                    hasMore = false;
                }
                
                offset += tiles.length;
            } else {
                console.error('Search failed:', res.message);
                hasMore = false;
            }
        })
        .catch(err => {
            console.error('Error loading tiles:', err);
            hasMore = false;
        })
        .finally(() => {
            loading = false;
            spinner.classList.remove('active');
            const trigger = document.getElementById('loadingTrigger');
            if (trigger) {
                if (hasMore) {
                    trigger.classList.add('has-more');
                } else {
                    trigger.classList.remove('has-more');
                }
            }
            if (typeof updateScrollVariables === 'function') {
                updateScrollVariables();
            }
        });
}

// Background Image Lazy Loader
let tileBgObserver = null;
function getTileBgObserver() {
    if (!tileBgObserver && 'IntersectionObserver' in window) {
        tileBgObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const el = entry.target;
                    if (el.dataset.bg) {
                        el.style.background = el.dataset.bg;
                        delete el.dataset.bg;
                    }
                    tileBgObserver.unobserve(el);
                }
            });
        }, {
            rootMargin: '300px 0px'
        });
    }
    return tileBgObserver;
}

// Apply custom background and modular theme override classes to a tile element
function applyTileTheme(tileElement, backgroundValue, lazy = false) {
    if (!tileElement) return;

    // Remove any existing theme-* classes
    Array.from(tileElement.classList)
        .filter(c => c.startsWith('theme-'))
        .forEach(c => tileElement.classList.remove(c));

    if (!backgroundValue || typeof backgroundValue !== 'string' || !backgroundValue.trim()) {
        tileElement.style.background = '';
        delete tileElement.dataset.bg;
        return;
    }

    const trimmed = backgroundValue.trim();
    const commentMatch = trimmed.match(/\/\*\s*([a-zA-Z0-9_-]+)\s*\*\//);
    const cleanBackground = trimmed.replace(/\/\*.*?\*\//g, '').trim();

    if (cleanBackground) {
        if (lazy && cleanBackground.includes('url(')) {
            const observer = getTileBgObserver();
            if (observer) {
                tileElement.dataset.bg = cleanBackground;
                observer.observe(tileElement);
            } else {
                tileElement.style.background = cleanBackground;
                delete tileElement.dataset.bg;
            }
        } else {
            tileElement.style.background = cleanBackground;
            delete tileElement.dataset.bg;
        }
    } else {
        tileElement.style.background = '';
        delete tileElement.dataset.bg;
    }

    if (commentMatch) {
        const rawTag = commentMatch[1].toLowerCase().replace(/[-_]/g, '');
        let mode = 'dark';
        let color = '';

        if (rawTag.startsWith('light')) {
            mode = 'light';
            color = rawTag.replace('light', '');
        } else if (rawTag.startsWith('dark')) {
            mode = 'dark';
            color = rawTag.replace('dark', '');
        } else {
            color = rawTag;
            if (color === 'yellow') {
                mode = 'light';
            } else {
                mode = 'dark';
            }
        }

        tileElement.classList.add(`theme-${mode}`);
        if (color && ['blue', 'red', 'green', 'yellow'].includes(color)) {
            tileElement.classList.add(`theme-${color}`);
        }
    }
}
window.applyTileTheme = applyTileTheme;

// Create the DOM element for a tile
function createTileElement(tile, isMini = false) {
    const tileDiv = document.createElement('div');
    tileDiv.className = 'tile';
    
    // Set custom CSS property for theme accent color from database
    tileDiv.style.setProperty('--tile-color', tile.accent_color || '#fbbf24');

    // Set custom background style & theme class if specified (lazy-load for main grid, immediate for mini/similar)
    applyTileTheme(tileDiv, tile.background, !isMini);

    // Opacity overlay for invisible tiles in admin mode
    if (tile.visible === false) {
        tileDiv.classList.add('invisible-tile');
    }

    // Secret indicator icon for protected tiles (unlocked via X-Reference or shown in admin mode)
    if (tile.protected || (isAdmin && tile.secret)) {
        const secretIndicator = document.createElement('div');
        secretIndicator.className = 'tile-secret-indicator';
        secretIndicator.title = (isAdmin && tile.secret) ? `Geschützt (Code: ${tile.secret})` : 'Exklusiver Inhalt';
        secretIndicator.innerHTML = '<i class="fa-solid fa-key"></i>';
        tileDiv.appendChild(secretIndicator);
    }
    
    const contentWrapper = document.createElement('div');
    contentWrapper.className = 'tile-content';
    contentWrapper.innerHTML = tile.teaser || '';
    tileDiv.appendChild(contentWrapper);
    
    // Admin editing icons overlay
    if (isAdmin && !isMini && typeof window.renderAdminControls === 'function') {
        window.renderAdminControls(tileDiv, tile);
    }
    
    // Main tile click behavior
    tileDiv.addEventListener('click', () => {
        if (tile.type === 'link') {
            if (tile.link) {
                window.open(tile.link, '_blank');
            }
        } else {
            openLightbox(tile);
        }
    });
    
    return tileDiv;
}

let activeLightboxTile = null;
let isProgrammaticRouting = false;
let inFlightRouteKey = null;
let similarTilesController = null;

// Format hash for tile depending on default app language vs tile language
function getHashForTile(tile) {
    const tileName = tile.name.toLowerCase();
    const tileLang = (tile.lang || lang).toLowerCase();
    const defaultLang = lang.toLowerCase();
    
    if (tileLang !== defaultLang) {
        return `#${tileName}:${tileLang}`;
    }
    return `#${tileName}`;
}

// Parse current window URL (hash, pathname, search) for tile name and language
function parseURLForTile() {
    let tileName = '';
    let tileLang = null;

    const supportedCodes = appConfig && appConfig.supported_languages ? Object.keys(appConfig.supported_languages) : ['de', 'en'];

    // 1. Check Hash first (e.g. #support, #support:en, #contact:en, #en/contact)
    const rawHash = window.location.hash ? window.location.hash.substring(1) : '';
    if (rawHash) {
        let hashStr = rawHash.trim();
        try {
            hashStr = decodeURIComponent(hashStr);
        } catch (e) {}
        if (hashStr.startsWith('/')) hashStr = hashStr.substring(1);

        if (hashStr.includes(':')) {
            const parts = hashStr.split(':');
            tileName = parts[0].trim();
            tileLang = parts[1].trim().toLowerCase();
        } else if (hashStr.includes('/')) {
            const parts = hashStr.split('/').filter(Boolean);
            if (parts.length >= 2 && supportedCodes.includes(parts[0].toLowerCase())) {
                tileLang = parts[0].toLowerCase();
                tileName = parts[1];
            } else if (parts.length > 0) {
                tileName = parts[parts.length - 1];
            }
        } else {
            tileName = hashStr;
        }
    }

    // 2. Check Pathname if no hash tile found (e.g. /support, /leben/support, /de/support)
    if (!tileName) {
        const rawSegments = window.location.pathname.split('/').filter(Boolean);
        const pathSegments = rawSegments.map(s => {
            try {
                return decodeURIComponent(s);
            } catch (e) {
                return s;
            }
        });
        const ignoredPaths = ['leben', 'index.html'];
        const cleanSegments = pathSegments.filter(s => !ignoredPaths.includes(s.toLowerCase()));

        if (cleanSegments.length > 0) {
            if (cleanSegments.length >= 2 && supportedCodes.includes(cleanSegments[0].toLowerCase())) {
                tileLang = cleanSegments[0].toLowerCase();
                tileName = cleanSegments[1];
            } else {
                const candidate = cleanSegments[cleanSegments.length - 1];
                if (!supportedCodes.includes(candidate.toLowerCase())) {
                    tileName = candidate;
                }
            }
        }
    }

    // 3. Search parameters override (e.g. ?lang=en)
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('lang')) {
        const queryLang = urlParams.get('lang').trim().toLowerCase();
        if (supportedCodes.includes(queryLang)) {
            tileLang = queryLang;
        }
    }

    if (tileName) {
        tileName = tileName.trim().toLowerCase();
    }

    return { name: tileName || null, lang: tileLang };
}

// Handle URL routing based on hash or pathname
function handleURLRouting() {
    if (isProgrammaticRouting) return;
    const route = parseURLForTile();
    
    if (route.name) {
        // "Language would be stuffed into the call, if not attached to the url"
        const fetchLang = route.lang || lang;
        const routeKey = `${route.name.toLowerCase()}:${fetchLang}`;
        
        // Skip re-fetching if active tile is already showing this tile and language
        if (activeLightboxTile && 
            activeLightboxTile.name.toLowerCase() === route.name.toLowerCase() && 
            activeLightboxTile.lang === fetchLang) {
            return;
        }

        // Prevent duplicate concurrent in-flight requests for the same tile and language
        if (inFlightRouteKey === routeKey) {
            return;
        }
        inFlightRouteKey = routeKey;

        fetch(`/api/tiles/${encodeURIComponent(route.name)}?lang=${encodeURIComponent(fetchLang)}`, { headers: buildApiHeaders() })
            .then(res => res.json())
            .then(res => {
                if (res.status === 'success' && res.tile) {
                    openLightbox(res.tile, false);
                } else {
                    // Tile not found by exact name: close lightbox, put keyword into search input, and run search
                    const dialog = document.getElementById('detailsDialog');
                    if (dialog && dialog.open) {
                        activeLightboxTile = null;
                        dialog.close();
                    }
                    
                    const searchInput = document.getElementById('searchInput');
                    if (searchInput) {
                        searchInput.value = route.name;
                        q = route.name;
                        resetAndLoad();
                    }
                }
            })
            .catch(err => {
                console.error("Routing tile load failed:", err);
                const searchInput = document.getElementById('searchInput');
                if (searchInput) {
                    searchInput.value = route.name;
                    q = route.name;
                    resetAndLoad();
                }
            })
            .finally(() => {
                if (inFlightRouteKey === routeKey) {
                    inFlightRouteKey = null;
                }
            });
    } else {
        // No tile specified in URL: close lightbox if open
        const dialog = document.getElementById('detailsDialog');
        if (dialog && dialog.open) {
            activeLightboxTile = null;
            dialog.close();
        }
    }
}

// Tag list items whose first non-whitespace node is actually a <strong> or <em> element.
// CSS :first-child ignores text nodes, which would break mid-sentence bold/italic phrases onto their own line.
function markStructuredListItems(container) {
    if (!container) return;
    container.querySelectorAll('.lightbox-article li').forEach(li => {
        let first = li.firstChild;
        while (
            first &&
            ((first.nodeType === Node.TEXT_NODE && !first.textContent.trim()) ||
                first.nodeType === Node.COMMENT_NODE)
        ) {
            first = first.nextSibling;
        }
        if (first && first.nodeType === Node.ELEMENT_NODE && (first.tagName === 'STRONG' || first.tagName === 'EM')) {
            li.classList.add('lead-label');
        }
    });
}

// Open Lightbox details dialog
function openLightbox(tile, updateHistory = true) {
    activeLightboxTile = tile;
    const dialog = document.getElementById('detailsDialog');
    const header = document.getElementById('detailsDialogHeader');
    const dialogBody = document.getElementById('detailsDialogBody');
    const articleContainer = document.getElementById('detailsArticleContent') || dialogBody;
    const infoPanel = document.getElementById('detailsInfoPanel');
    const infoBtn = document.getElementById('infoDetailsBtn');

    if (infoPanel) infoPanel.style.display = 'none';
    if (infoBtn) infoBtn.classList.remove('active');
    if (dialogBody) dialogBody.scrollTop = 0;

    // Abort any pending similar-tiles request from previous tile and purge existing see-also sections
    if (similarTilesController) {
        similarTilesController.abort();
        similarTilesController = null;
    }
    const staleSections = (dialogBody || document).querySelectorAll('.see-also-section');
    staleSections.forEach(el => el.remove());
    
    header.textContent = tile.title;
    articleContainer.innerHTML = '<div style="display:flex; justify-content:center; padding: 2rem;"><div class="spinner active"></div></div>';
    
    if (!dialog.open) {
        dialog.showModal();
    }

    // Update history state for back-navigation support without triggering event loops
    if (updateHistory) {
        const newHash = getHashForTile(tile);
        if (window.location.hash !== newHash) {
            isProgrammaticRouting = true;
            history.pushState({ tileName: tile.name, lang: tile.lang }, '', newHash);
            setTimeout(() => { isProgrammaticRouting = false; }, 0);
        }
    }
    
    const tryRenderEditButton = (tileObj, targetBody) => {
        if (window.adminScriptLoaded && typeof window.renderLightboxEditButton === 'function') {
            window.renderLightboxEditButton(tileObj, targetBody);
        }
    };

    // If it points to an HTML content file
    if (tile.content_file) {
        const isAdminSession = (typeof isAdmin !== 'undefined' && isAdmin) || (window.adminScriptLoaded);
        const cacheBuster = isAdminSession ? `?v=${Date.now()}` : (tile.updated_at ? `?v=${encodeURIComponent(tile.updated_at)}` : `?v=${Date.now()}`);
        fetch(`content/${tile.content_file}${cacheBuster}`)
            .then(res => {
                if (!res.ok) throw new Error("File not found");
                return res.text();
            })
            .then(html => {
                articleContainer.innerHTML = html;
                markStructuredListItems(articleContainer);
                tryRenderEditButton(tile, articleContainer);
                loadSimilarTiles(tile.name, articleContainer);
            })
            .catch(err => {
                articleContainer.innerHTML = `
                    <div class="lightbox-article">
                        <h2>${tile.title}</h2>
                        <div class="article-body">
                            ${tile.teaser || ''}
                            <p style="color:var(--danger); margin-top: 1rem;"><i class="fa-solid fa-triangle-exclamation"></i> Inhaltsdatei "${tile.content_file}" konnte nicht geladen werden.</p>
                        </div>
                    </div>
                `;
                markStructuredListItems(articleContainer);
                tryRenderEditButton(tile, articleContainer);
                loadSimilarTiles(tile.name, articleContainer);
            });
    } else {
        // Fallback to database html rendering
        articleContainer.innerHTML = `
            <div class="lightbox-article">
                <h2>${tile.title}</h2>
                <div class="article-body">
                    ${tile.teaser || ''}
                </div>
            </div>
        `;
        markStructuredListItems(articleContainer);
        tryRenderEditButton(tile, articleContainer);
        loadSimilarTiles(tile.name, articleContainer);
    }
}

// Refresh active lightbox window helper
window.refreshActiveLightbox = function() {
    if (activeLightboxTile) {
        if (!activeLightboxTile.content_file) {
            fetch(`/api/tiles/${encodeURIComponent(activeLightboxTile.name)}?lang=${activeLightboxTile.lang}`, { headers: buildApiHeaders() })
                .then(r => r.json())
                .then(r => {
                    if (r.status === 'success') {
                        openLightbox(r.tile, false);
                    }
                });
        } else {
            openLightbox(activeLightboxTile, false);
        }
    }
};

// Format timestamp helper
function formatDateTime(dateStr) {
    if (!dateStr) return '-';
    try {
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return dateStr;
        return d.toLocaleDateString(navigator.language || undefined, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch (e) {
        return dateStr;
    }
}

// Toggle and fetch Lightbox Metadata Info Panel
function toggleLightboxInfoPanel() {
    const panel = document.getElementById('detailsInfoPanel');
    const infoBtn = document.getElementById('infoDetailsBtn');
    const dialogBody = document.getElementById('detailsDialogBody');
    if (!panel || !activeLightboxTile) return;

    if (panel.style.display === 'block') {
        panel.style.display = 'none';
        if (infoBtn) infoBtn.classList.remove('active');
        return;
    }

    panel.style.display = 'block';
    if (infoBtn) infoBtn.classList.add('active');

    if (dialogBody && dialogBody.scrollTop > 0) {
        dialogBody.scrollTo({ top: 0, behavior: 'smooth' });
    }

    panel.innerHTML = '<div style="display:flex; justify-content:center; padding: 1rem;"><div class="spinner active"></div></div>';

    fetch(`/api/tiles/${encodeURIComponent(activeLightboxTile.name)}/versions`, { headers: buildApiHeaders() })
        .then(res => res.json())
        .then(res => {
            if (res.status === 'success' && res.versions) {
                renderLightboxInfoPanel(res.versions);
            } else {
                panel.innerHTML = `<div style="color:var(--danger); padding:0.5rem 0;">Metadata loading failed.</div>`;
            }
        })
        .catch(err => {
            console.error("Failed to fetch tile info:", err);
            panel.innerHTML = `<div style="color:var(--danger); padding:0.5rem 0;">Metadata error.</div>`;
        });
}

// Render content of Lightbox Metadata Info Panel
function renderLightboxInfoPanel(versions) {
    const panel = document.getElementById('detailsInfoPanel');
    if (!panel || !activeLightboxTile) return;

    const currentVersion = versions.find(v => v.lang === activeLightboxTile.lang) || activeLightboxTile;
    const createdAtText = formatDateTime(currentVersion.created_at || activeLightboxTile.created_at);
    const updatedAtText = formatDateTime(currentVersion.updated_at || activeLightboxTile.updated_at);

    const heroDetails = appConfig && appConfig.hero ? (appConfig.hero[lang] || appConfig.hero['de'] || {}) : {};
    const t = {
        created: heroDetails.metaCreated,
        updated: heroDetails.metaUpdated,
        availableLangs: heroDetails.metaAvailableLangs,
        source: heroDetails.metaSource,
        active: heroDetails.metaActive
    };
    const supportedMap = appConfig && appConfig.supported_languages ? appConfig.supported_languages : {};

    let html = `
        <div class="info-timestamps-grid">
            <div class="info-timestamp-item">
                <i class="fa-regular fa-calendar-plus" style="color:var(--accent-gold,#fbbf24)"></i>
                <span><strong>${t.created}:</strong> ${createdAtText}</span>
            </div>
            <div class="info-timestamp-item">
                <i class="fa-regular fa-clock" style="color:var(--accent-gold,#fbbf24)"></i>
                <span><strong>${t.updated}:</strong> ${updatedAtText}</span>
            </div>
        </div>
        <div class="info-panel-section">
            <div class="info-panel-title">${t.availableLangs} (${versions.length})</div>
            <div class="info-languages-list">
    `;

    versions.forEach((v, index) => {
        const isSource = (index === 0);
        const isCurrent = (v.lang === activeLightboxTile.lang);
        const langName = supportedMap[v.lang] || v.lang.toUpperCase();
        const hashtag = `#${v.name || activeLightboxTile.name}:${v.lang}`;
        const vUpdated = formatDateTime(v.updated_at);

        html += `
            <div class="info-lang-item ${isCurrent ? 'is-current' : ''}" data-lang="${v.lang}" data-name="${v.name || activeLightboxTile.name}">
                <div class="info-lang-left">
                    <span class="info-lang-code">${hashtag}</span>
                    <span class="info-lang-name">${langName}</span>
                    ${isSource ? `<span class="info-source-badge">${t.source}</span>` : ''}
                    ${isCurrent ? `<span class="info-current-badge">${t.active}</span>` : ''}
                </div>
                <div class="info-lang-right">
                    <span><i class="fa-regular fa-clock"></i> ${vUpdated}</span>
                </div>
            </div>
        `;
    });

    html += `
            </div>
        </div>
    `;

    panel.innerHTML = html;

    panel.querySelectorAll('.info-lang-item').forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            const targetLang = item.getAttribute('data-lang');
            const targetName = item.getAttribute('data-name');
            if (targetLang === activeLightboxTile.lang) return;

            fetch(`/api/tiles/${encodeURIComponent(targetName)}?lang=${encodeURIComponent(targetLang)}`, { headers: buildApiHeaders() })
                .then(r => r.json())
                .then(r => {
                    if (r.status === 'success' && r.tile) {
                        openLightbox(r.tile, true);
                    }
                });
        });
    });
}


// Fetch and append similar tiles at the bottom of the lightbox
function loadSimilarTiles(tileName, targetBody) {
    if (similarTilesController) {
        similarTilesController.abort();
    }
    similarTilesController = new AbortController();
    const currentController = similarTilesController;

    fetch(`/api/tiles?similar=${encodeURIComponent(tileName)}&lang=${lang}&limit=4`, { 
        headers: buildApiHeaders(),
        signal: currentController.signal 
    })
        .then(res => res.json())
        .then(res => {
            if (currentController.signal.aborted) return;
            if (!activeLightboxTile || activeLightboxTile.name.toLowerCase() !== tileName.toLowerCase()) return;

            if (res.status === 'success' && res.tiles && res.tiles.length > 0) {
                // Ensure no existing see-also section is duplicated in targetBody or the dialog
                const existingSections = (targetBody || document).querySelectorAll('.see-also-section');
                existingSections.forEach(el => el.remove());

                const section = document.createElement('div');
                section.className = 'see-also-section';
                const heroDetails = appConfig && appConfig.hero ? (appConfig.hero[lang] || appConfig.hero['de'] || {}) : {};
                const titleText = heroDetails.relatedTopicsTitle;
                section.innerHTML = `<h3 class="see-also-title">${titleText}</h3>`;
                
                const grid = document.createElement('div');
                grid.className = 'see-also-grid';
                
                res.tiles.forEach(item => {
                    const card = createTileElement(item, true);
                    grid.appendChild(card);
                });
                
                section.appendChild(grid);
                targetBody.appendChild(section);
            }
        })
        .catch(err => {
            if (err.name !== 'AbortError') {
                console.error("Error loading similar tiles:", err);
            }
        });
}

// Setup Scroll Observer for infinite scroll
function setupScrollObserver() {
    if (observer) observer.disconnect();
    
    const trigger = document.getElementById('loadingTrigger');
    if (!trigger) return;
    if (hasMore) trigger.classList.add('has-more');

    observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMore && !loading) {
            loadMore();
        }
    }, {
        rootMargin: '1000px 0px'
    });
    
    observer.observe(trigger);
}

// Debounce helper
function debounce(func, wait) {
    let timeout;
    return function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
}

// Setup click and input listeners
function setupEventHandlers() {
    // Debounced search
    const searchInput = document.getElementById('searchInput');
    searchInput.addEventListener('input', debounce((e) => {
        q = e.target.value.trim();
        resetAndLoad();
    }, 400));
    
    // Clear suggestion activity if typing
    searchInput.addEventListener('keydown', () => {
        const container = document.getElementById('categorySuggestions');
        if (container) {
            container.querySelectorAll('.suggestion-pill').forEach(p => p.classList.remove('active'));
        }
    });

    // Infinite Scroll setup
    setupScrollObserver();

    const infoDetailsBtn = document.getElementById('infoDetailsBtn');
    if (infoDetailsBtn) {
        infoDetailsBtn.addEventListener('click', toggleLightboxInfoPanel);
    }

    // Dialog closers (only non-admin ones)
    const detailsDialogEl = document.getElementById('detailsDialog');
    if (detailsDialogEl) {
        document.getElementById('closeDetailsBtn').addEventListener('click', () => {
            detailsDialogEl.close();
        });

        // Reset URL hashtag when dialog is closed cleanly without triggering event loop
        detailsDialogEl.addEventListener('close', () => {
            activeLightboxTile = null;
            if (window.location.hash) {
                isProgrammaticRouting = true;
                const cleanUrl = window.location.pathname + window.location.search;
                history.pushState(null, '', cleanUrl);
                setTimeout(() => { isProgrammaticRouting = false; }, 0);
            }
        });
    }

    // Back-navigation history event listeners (debounced to coalesce synchronous popstate + hashchange events)
    let navEventTimer = null;
    const handleNavEvent = () => {
        if (!isProgrammaticRouting) {
            clearTimeout(navEventTimer);
            navEventTimer = setTimeout(() => {
                handleURLRouting();
            }, 10);
        }
    };
    window.addEventListener('popstate', handleNavEvent);
    window.addEventListener('hashchange', handleNavEvent);

    // Close on click outside modal
    window.addEventListener('click', (e) => {
        const details = document.getElementById('detailsDialog');
        const login = document.getElementById('loginDialog');
        if (e.target === details) details.close();
        if (login && e.target === login) login.close();
        
        // If admin script is loaded and active, delegate modal clicking outside to close
        if (window.adminScriptLoaded && typeof window.handleAdminModalClose === 'function') {
            window.handleAdminModalClose(e);
        }
    });

    // Admin trigger action (loads admin.js on demand!)
    document.getElementById('adminTrigger').addEventListener('click', () => {
        if (!isAdmin) {
            lazyLoadAdmin(() => {
                document.getElementById('loginDialog').showModal();
                document.getElementById('adminPassword').focus();
            });
        }
    });

    // Theme Toggle Button click handler
    const themeBtn = document.getElementById('themeToggleBtn');
    if (themeBtn) {
        themeBtn.addEventListener('click', () => {
            const isLight = document.body.classList.contains('light-theme');
            if (isLight) {
                document.body.classList.remove('light-theme');
                localStorage.setItem('theme', 'dark');
                themeBtn.innerHTML = '<i class="fa-solid fa-moon"></i>';
            } else {
                document.body.classList.add('light-theme');
                localStorage.setItem('theme', 'light');
                themeBtn.innerHTML = '<i class="fa-solid fa-sun"></i>';
            }
            
            // Refresh active Monaco editor themes if open
            if (window.monacoLoaded && window.monaco) {
                const monacoTheme = document.body.classList.contains('light-theme') ? 'vs' : 'vs-dark';
                monaco.editor.setTheme(monacoTheme);
            }
        });
    }

    // Language dropdown handlers
    const langDropdown = document.getElementById('langDropdown');
    const langTriggerBtn = document.getElementById('langTriggerBtn');
    if (langTriggerBtn && langDropdown) {
        langTriggerBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            langDropdown.classList.toggle('active');
        });
        
        // Close dropdown when clicking outside
        document.addEventListener('click', () => {
            langDropdown.classList.remove('active');
        });
    }
    
    // Language items switch handlers (using event delegation on the dropdown menu)
    const langDropdownMenu = document.getElementById('langDropdownMenu');
    if (langDropdownMenu) {
        langDropdownMenu.addEventListener('click', (e) => {
            const item = e.target.closest('.dropdown-item');
            if (!item) return;
            
            e.preventDefault();
            const selectedLang = item.getAttribute('data-lang');
            if (selectedLang && selectedLang !== lang) {
                lang = selectedLang;
                localStorage.setItem('lang', lang);
                
                // Update UI, reload configs and tiles
                updateLanguageUI();
                applyHeroConfig();
                applySuggestionsConfig();
                resetAndLoad();
            }
            if (langDropdown) {
                langDropdown.classList.remove('active');
            }
        });
    }
}

// -------------------------------------------------------------
// ADMINISTRATIVE LOADERS
// -------------------------------------------------------------

// Verify admin session on load (the HttpOnly session cookie decides)
function checkAdminStatus() {
    fetch('/api/admin/check', { headers: buildApiHeaders() })
        .then(res => {
            if (res.ok) {
                lazyLoadAdmin(() => {
                    setAdminMode(true);
                    resetAndLoad(); // Reload list to include invisible tiles
                });
            }
        })
        .catch(err => console.error("Error checking auth status:", err));
}

// Lazy-load admin operations script and styles
function lazyLoadAdmin(callback) {
    if (adminScriptLoaded) {
        if (callback) callback();
        return;
    }
    
    // 1. Load admin.css stylesheet
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'admin.css?v=' + Date.now();
    document.head.appendChild(link);

    // 2. Load admin.html (injecting dialogs) and admin.js in parallel
    const htmlPromise = fetch('admin.html?v=' + Date.now())
        .then(response => {
            if (!response.ok) throw new Error("Could not load admin.html");
            return response.text();
        });

    const scriptPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'admin.js?v=' + Date.now();
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("Error loading admin.js"));
        document.head.appendChild(script);
    });

    Promise.all([htmlPromise, scriptPromise])
        .then(([html]) => {
            // Inject the dialog elements into the DOM
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = html;
            
            const dialogs = tempDiv.querySelectorAll('dialog');
            dialogs.forEach(dialog => {
                document.body.appendChild(dialog);
            });

            // Inject Admin Bar into .container if loaded from admin.html
            const adminBar = tempDiv.querySelector('#adminBar');
            if (adminBar && !document.getElementById('adminBar')) {
                const container = document.querySelector('.container');
                if (container) {
                    container.insertBefore(adminBar, container.firstChild);
                } else {
                    document.body.insertBefore(adminBar, document.body.firstChild);
                }
            }

            // Initialize admin listeners and scripts
            if (typeof window.initAdmin === 'function') {
                window.initAdmin();
            } else {
                throw new Error("initAdmin not found on window object");
            }

            adminScriptLoaded = true;
            window.adminScriptLoaded = true;
            if (callback) callback();
        })
        .catch(err => {
            console.error("Error lazy-loading admin resources in parallel:", err);
        });
}

// Enable/Disable admin view controls
function setAdminMode(active) {
    isAdmin = active;
    const adminBar = document.getElementById('adminBar');
    if (adminBar) {
        if (active) {
            adminBar.classList.add('active');
            lazyLoadMonaco();
        } else {
            adminBar.classList.remove('active');
        }
    }
}
