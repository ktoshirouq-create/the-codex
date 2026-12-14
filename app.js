document.addEventListener('DOMContentLoaded', () => {

    // Declared up here on purpose. Seeding on a fresh device runs long before the
    // sync module below, and savePreps() -> scheduleSettingsPush() touches this on
    // the way through; left where it was used, the whole handler died in the TDZ
    // and the app came up blank for anyone opening it for the first time.
    let settingsPushTimer = null;
    let modalCloseTimer = null;   // the shared sheet's closing animation

    // Categories that come in a bottle with a strength on the label. Up here
    // with the other early state: the shelf renders long before the section
    // this used to sit in, and a const read before its line kills the handler.
    const BOTTLED_CATS = ['amber-glow', 'neon-cyan'];
    const DRINK_TYPES = ['signature', 'twist', 'classic'];
    const DRINK_TYPE_LABELS = { signature: 'SIGNATURE', twist: 'CLASSICS WITH TWISTS', classic: 'CLASSICS' };
    const FIZZ_BOTTLE_ML = 200;      // house standard bottle for soda and mixers
    const MIXER_UNITS = ['top', 'ml', '%'];
    const PLAIN_UNITS = ['ml', '%'];       // everything that cannot be topped
    const BOTTLE_SIZES = [200, 250, 330, 500, 700, 750, 1000];   // and OTHER
    let shelfData = {};              // read by getIngBottleSize during the first render
    // "Ginger Beer" in a spec and "Ginger beer" on the shelf are one bottle.
    const shelfLookup = (name) => {
        if (!shelfData) return null;
        if (shelfData[name]) return shelfData[name];
        const key = (name || '').toLowerCase().trim();
        const hit = Object.keys(shelfData).find(n => n.toLowerCase().trim() === key);
        return hit ? shelfData[hit] : null;
    };

    // --- BATCHING ENGINE RULES (THE BOUNCER) ---
    const BATCH_CONFIG = {


    };

    // Category restrictions removed — real batches mix spirits, juice, syrup and
    // milk (clarified drinks especially), and the rules blocked valid specs.
    function canAddToBatch(catClass, batchType) {
        if (batchType === 'Mocktail' || batchType === 'Custom') return true; 
        const config = BATCH_CONFIG[batchType];
        if (!config) return true;
        return config.allowedCategories.includes(catClass);
    }

    // --- STATE & CONFIG ---
    const API_URL = 'https://script.google.com/macros/s/AKfycbx_fku9O9Ljbul6DIYuattXyjtu2fH9U_Reb24irImb1vU60jxDJWExv4yy9s1k0w3Q/exec';
    let recipeVault = {};
    let parsedStagingData = []; 
    let editingCocktailName = null;

    window.lastUsedRound = 1;
    let activeAbvSpec = null;

   // --- HELPERS ---
    const capitalize = (str) => str.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
    const triggerHaptic = (t = 'light') => {
        if (!navigator.vibrate) return;
        t === 'heavy' ? navigator.vibrate([80, 40, 80]) : navigator.vibrate(30);
    };

    // --- INGREDIENT CATEGORIZATION (shared by parser + builder name fallback) ---
    const SYRUP_KEYS = ['syrup', 'sugar', 'agave', 'honey', 'gomme', 'orgeat', 'falernum', 'grenadine', 'cordial'];
    const LIQUEUR_KEYS = ['liqueur', 'licor', 'amaro', 'campari', 'aperol', 'vermouth', 'cointreau', 'triple sec', 'chartreuse', 'bénédictine', 'benedictine', 'maraschino', 'amaretto', 'disaronno', 'dissarono', 'kahlua', 'tia maria', 'baileys', 'irish cream', 'crème de', 'creme de', 'sambuca', 'absinthe', 'pastis', 'sherry', 'port', 'madeira', 'lillet', 'suze', 'fernet', 'jägermeister', 'jagermeister', 'drambuie', 'galliano', 'frangelico', 'midori', 'curaçao', 'curacao', 'st-germain', 'st. germain', 'bitters', 'angostura', 'peychaud', 'wine', 'champagne', 'prosecco', 'cava'];
    // milk and cream are not juices; egg is matched earlier by its own rule
    const JUICE_KEYS = ['juice', 'lemon', 'lime', 'orange', 'grapefruit', 'pineapple', 'cranberry', 'apple', 'tomato', 'water', 'soda', 'tonic', 'cola', 'ginger beer', 'coconut', 'yuzu', 'passion', 'mango', 'raspberry', 'strawberry', 'blackberry', 'blueberry', 'watermelon', 'cucumber', 'kiwi', 'lychee', 'guava', 'peach', 'pear', 'rhubarb', 'beetroot', 'carrot', 'fig'];

    // Bitters, egg white and the odds and ends all behave the same way: counted
    // in dashes, never part of the drink's volume. They only differ in what they
    // are, so the behaviour lives in one predicate and the categories stay free
    // to carry their own label and colour.
    // K2 is the big fridge, K3 is dry storage. Spirits, liqueurs, bitters and
    // tinctures live on a dry shelf; everything else is assumed cold until told
    // otherwise. Falling back to K2 for everything put the whole back bar in
    // the fridge on the restock list.
    const DRY_CATS = ['amber-glow', 'neon-cyan', 'bitters-rust', 'tincture-herb'];
    const locForCat = (cat) => DRY_CATS.includes(cat) ? 'K3' : 'K2';
    function locFor(name) {
        const d = shelfData && shelfData[name];
        if (d && d.loc) return d.loc;
        return locForCat(d && d.category);
    }

    const DASH_CATS = ['static-ruby', 'bitters-rust', 'egg-silk', 'tincture-herb'];
    const isDashCat = (c) => DASH_CATS.includes(c);

    function categorizeIngredient(name) {
        const low = (name || '').toLowerCase().trim();
        if (!low) return 'amber-glow';
        if (/spirit\s*batch/.test(low)) return 'amber-glow';
        if (/juice\s*batch/.test(low)) return 'juice-glow';
        if (/mocktail/.test(low)) return 'juice-glow';
        if (/cream.*batch/.test(low)) return 'magenta-glow';
        if (/espresso\s*batch/.test(low)) return 'coffee-dark';
        if (/espresso|cold\s*brew|coffee/.test(low)) return 'coffee-dark';
        if (/puree/.test(low)) return 'puree-mango';
        // Before the mixer rule: "chocolate bitters" contains "cola", and a bitters
        // bottle is never a mixer.
        if (/bitters|angostura|ango\b|peychaud/.test(low)) return 'bitters-rust';
        if (/egg\s*white|^egg$|aquafaba|foamer|vegan foam/.test(low)) return 'egg-silk';
        if (/tincture/.test(low)) return 'tincture-herb';
        if (/saline|absinthe rinse/.test(low)) return 'static-ruby';
        if (/soda|sparkling|tonic|sprite|\bcola\b|\bcoke\b|ginger beer|ginger ale|fever.?tree|mystic|lemonade|mixer/.test(low)) return 'mixer-fizz';
        if (SYRUP_KEYS.some(k => low.includes(k))) return 'magenta-glow';
        if (LIQUEUR_KEYS.some(k => low.includes(k))) return 'neon-cyan';
        // Dairy after liqueurs, so Baileys and Irish cream stay liqueurs.
        // It is not a juice and it is certainly not a spirit, which is what
        // the fallback below would otherwise make of it.
        if (/\bmilk\b|\bcream\b|yoghurt|yogurt/.test(low)) return 'static-ruby';
        if (JUICE_KEYS.some(k => low.includes(k))) return 'juice-glow';
        return 'amber-glow';
    }

    // --- TOASTS (brief confirmation, with optional undo) ---
    let toastTimer = null;
    function showToast(message, undoFn) {
        let el = document.getElementById('codex-toast');
        if (!el) {
            document.body.insertAdjacentHTML('beforeend', '<div id="codex-toast" class="codex-toast hidden"></div>');
            el = document.getElementById('codex-toast');
        }
        el.innerHTML = `<span class="toast-msg"></span>` + (undoFn ? `<button class="toast-undo">UNDO</button>` : '');
        el.querySelector('.toast-msg').innerText = message;
        if (undoFn) {
            el.querySelector('.toast-undo').addEventListener('click', () => {
                triggerHaptic('heavy');
                clearTimeout(toastTimer);
                el.classList.add('hidden');
                undoFn();
            });
        }
        el.classList.remove('hidden');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.add('hidden'), undoFn ? 5000 : 2600);
    }

    const showLoader = (m) => {
        const lText = document.querySelector('.loader-text');
        if (lText) lText.innerText = m;
        const loader = document.getElementById('loader');
        if (loader) {
            loader.style.display = 'flex';
            loader.style.opacity = '1';
        }
    };

    const hideLoader = () => {
        const loader = document.getElementById('loader');
        if (loader) {
            loader.style.opacity = '0'; 
            setTimeout(() => loader.style.display = 'none', 300);
        }
    };

    // --- BOUNCER QUICK CHECK ---
    const updateBouncer = () => {
        const today = new Date();
        const options = { year: 'numeric', month: 'short', day: 'numeric' };
        
        const date18 = new Date(today.getFullYear() - 18, today.getMonth(), today.getDate());
        const date20 = new Date(today.getFullYear() - 20, today.getMonth(), today.getDate());
        
        const d18El = document.getElementById('date-18');
        const d20El = document.getElementById('date-20');
        
        if (d18El) d18El.innerText = date18.toLocaleDateString('en-US', options).toUpperCase();
        if (d20El) d20El.innerText = date20.toLocaleDateString('en-US', options).toUpperCase();
    };
    updateBouncer();
    // Recompute on focus and hourly — otherwise the legal dates go stale past
    // midnight while the app sits open, which is exactly when they're used.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') updateBouncer();
    });
    setInterval(updateBouncer, 60 * 60 * 1000);

    // --- PULL TO REFRESH ---
    let touchStartY = 0;
    const scrollArea = document.getElementById('scroll-area');
    const ptrIndicator = document.getElementById('ptr-indicator');

    if (scrollArea && ptrIndicator) {
        scrollArea.addEventListener('touchstart', e => { if (scrollArea.scrollTop === 0) touchStartY = e.touches[0].clientY; }, {passive: true});
        scrollArea.addEventListener('touchmove', e => {
            if (scrollArea.scrollTop === 0 && touchStartY > 0) {
                const pullDistance = e.touches[0].clientY - touchStartY;
                if (pullDistance > 0 && pullDistance < 120) {
                    ptrIndicator.style.transform = `translateY(${pullDistance * 0.5}px)`;
                    ptrIndicator.style.opacity = pullDistance / 100;
                }
            }
        }, {passive: true});
        scrollArea.addEventListener('touchend', e => {
            if (scrollArea.scrollTop === 0 && touchStartY > 0) {
                const pullDistance = e.changedTouches[0].clientY - touchStartY;
                if (pullDistance > 70) {
                    ptrIndicator.innerText = "REFRESHING…";
                    triggerHaptic('heavy');
                    setTimeout(() => window.location.reload(true), 150); 
                } else {
                    ptrIndicator.style.transform = `translateY(-20px)`;
                    ptrIndicator.style.opacity = 0;
                }
            }
            touchStartY = 0;
        }, {passive: true});
    }

    // --- CUSTOM MODAL & PHYSICS ---
    const modal = document.getElementById('selection-modal');
    const modalContent = document.getElementById('modal-content-area');
    const dragZone = document.getElementById('modal-drag-zone');
    const dragHandle = document.querySelector('.drag-handle');
    let dragStartY = 0; let dragCurrentY = 0; let isDragging = false;

    function openSelectModal(title, options, onSelect, customInput = null) {
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = title;
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        
        options.forEach(opt => {
            const item = document.createElement('div');
            item.className = 'modal-item';
            if (opt.dot) {
                item.innerHTML = `<span class="cat-dot ${opt.dot}"></span>`;
                item.appendChild(document.createTextNode(opt.label));
            } else item.innerText = opt.label;
            item.onclick = () => { triggerHaptic(); onSelect(opt.value, opt.label, opt.data); closeSelectModal(); };
            list.appendChild(item);
        });
        
        if (customInput) {
            const wrap = document.createElement('div');
            wrap.className = 'modal-custom-input';
            const prefillVal = (customInput.prefill || '').replace(/"/g, '&quot;');
            wrap.innerHTML = `
                <input type="text" class="premium-text-input" placeholder="${customInput.placeholder || 'Custom…'}" value="${prefillVal}" style="margin-bottom: 0;">
                <button class="btn-primary" style="margin-top: 12px;">${customInput.btnLabel || 'ADD'}</button>
            `;
            const input = wrap.querySelector('input');
            const btn = wrap.querySelector('button');
            btn.addEventListener('click', () => {
                const val = input.value.trim();
                if (!val) return;
                triggerHaptic('heavy');
                customInput.onSubmit(val);
                closeSelectModal();
            });
            input.addEventListener('keydown', e => { if (e.key === 'Enter') btn.click(); });
            list.appendChild(wrap);
            // Select any prefilled text so you can just type the new value
            setTimeout(() => { input.focus(); if (input.value) input.select(); }, 350);
        }
        
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    // One section, from its own header.
    // Clearing hangs off the one number everybody already reads. The line that
    // tells you where the shift stands is the line you tap to end it — no small
    // buttons tucked into headers, nothing to hunt for.
    function openClearBoard() {
        const all = opsData.prep || [];
        if (!all.length) { showToast('Nothing to clear'); return; }
        const done = all.filter(isPrepTaskDone);
        const opts = [];
        if (done.length) opts.push({ label: `Clear what's done \u00b7 ${done.length}`, value: 'done' });
        const groups = [];
        all.forEach(t => { const g = prepGroupOf(t); if (!groups.includes(g)) groups.push(g); });
        groups.forEach(g => opts.push({
            label: `Clear ${g} \u00b7 ${all.filter(t => prepGroupOf(t) === g).length}`, value: 'g:' + g }));
        if (all.length > done.length || groups.length > 1) {
            opts.push({ label: `Clear everything \u00b7 ${all.length}`, value: 'all' });
        }
        if (!opts.length) { showToast('Nothing to clear'); return; }
        openSelectModal('CLEAR THE PREP BOARD', opts, (val) => {
            if (val === 'done') {
                const ids = new Set(done.map(t => t.taskId));
                clearPrep(t => ids.has(t.taskId));
            } else if (val === 'all') {
                openAfterCurrentSheet(() => openConfirmModal({
                    title: 'CLEAR THE BOARD',
                    message: `Clear all ${all.length} tasks? This cannot be undone once the toast goes.`,
                    confirmLabel: 'CLEAR EVERYTHING',
                    danger: true,
                    onConfirm: () => clearPrep(() => true)
                }));
            } else if (val.startsWith('g:')) {
                const g = val.slice(2);
                clearPrep(t => prepGroupOf(t) === g);
            }
        });
    }

    function clearPrep(predicate) {
        const kept = [], removed = [];
        (opsData.prep || []).forEach(t => (predicate(t) ? removed : kept).push(t));
        if (!removed.length) { showToast('Nothing to clear'); return; }
        const snapshot = (opsData.prep || []).slice();   // order included
        opsData.prep = kept;
        saveOps();
        renderOpsList();
        showToast(`Cleared ${removed.length} task${removed.length === 1 ? '' : 's'}`, () => {
            opsData.prep = snapshot;
            saveOps();
            renderOpsList();
            showToast('Put back');
        });
    }

    // --- SHEET DISMISSAL ---
    // Every sheet closes by tapping the dimmed backdrop or with the Android back
    // gesture. Back pushes a history entry so it pops the sheet instead of
    // leaving the app entirely.
    let sheetDepth = 0;
    function pushSheetState() {
        sheetDepth++;
        try { history.pushState({ codexSheet: sheetDepth }, ''); } catch {}
    }
    function popSheetState() {
        if (sheetDepth > 0) { sheetDepth--; try { history.back(); } catch {} }
    }
    function closeTopSheet() {
        const open = [
            ['prep-add-sheet', () => closePrepAddSheet()],
            ['restock-add-sheet', () => closeRestockAddSheet()]
        ];
        for (const [id, fn] of open) {
            const el = document.getElementById(id);
            if (el && !el.classList.contains('hidden')) { fn(); return true; }
        }
        if (modal && !modal.classList.contains('hidden')) { closeSelectModal(true); return true; }
        const sheet = document.getElementById('action-sheet-modal');
        if (sheet && !sheet.classList.contains('hidden')) { sheet.classList.add('hidden'); return true; }
        return false;
    }
    window.addEventListener('popstate', () => {
        if (sheetDepth > 0) { sheetDepth--; closeTopSheet(); }
    });

    // Tapping the dimmed backdrop closes whatever sheet is open
    if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) closeSelectModal(); });

    function closeSelectModal(fromBack) {
        if (!fromBack) popSheetState();
        if (!modalContent || !modal) return;
        triggerHaptic('light');
        modalContent.style.transform = `translateY(100%)`;
        clearTimeout(modalCloseTimer);
        modalCloseTimer = setTimeout(() => {
            modal.classList.add('hidden');
            modalContent.style.transform = '';
            modalContent.style.transition = '';
        }, 300);
    }

    // Opening any sheet cancels a close that is still animating, so a sheet
    // opened from another sheet's callback is not swept away behind it.
    const openAfterCurrentSheet = (fn) => setTimeout(fn, 350);

    // One way to set an ingredient's strength, wherever you meet it. The
    // button says CONFIRM while the number is untouched, because most of the
    // time the guess was right and retyping it is busywork.
    function openIngredientStrength(name, after) {
        const sh = shelfLookup(name);
        const cur = sh && typeof sh.abv === 'number' ? sh.abv : 40;
        openNumberModal(`${String(name).toUpperCase()}`, cur, '% ABV', (pct) => {
            if (!(pct >= 0) || pct > 100) return;
            const key = (sh && Object.keys(shelfData).find(n => shelfData[n] === sh)) || name;
            shelfData[key] = Object.assign({ category: categorizeIngredient(name) }, shelfData[key] || {},
                                           { abv: pct, abvAuto: false });
            saveShelf();
            showToast(`${name} set to ${r1(pct)}%`);
            after && after();
        }, { confirmAt: cur, min: 0 });
    }

    function cancelPendingSheetClose() {
        clearTimeout(modalCloseTimer);
        if (modalContent) { modalContent.style.transform = ''; modalContent.style.transition = ''; }
    }

    if (modal) {
        modal.onclick = (e) => { if(e.target === modal) closeSelectModal(); };
        document.getElementById('close-selection-modal').onclick = closeSelectModal;
    }

    function openConfirmModal({ title = 'CONFIRM', message, confirmLabel = 'CONFIRM', cancelLabel = 'CANCEL', danger = false, onConfirm }) {
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = title;
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const messageEl = document.createElement('div');
        messageEl.className = 'modal-message';
        messageEl.innerText = message;
        list.appendChild(messageEl);
        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        actions.innerHTML = `
            <button class="btn-secondary">${cancelLabel}</button>
            <button class="btn-primary ${danger ? 'burgundy-btn' : ''}">${confirmLabel}</button>
        `;
        actions.children[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); });
        actions.children[1].addEventListener('click', () => { triggerHaptic('heavy'); closeSelectModal(); if (onConfirm) onConfirm(); });
        list.appendChild(actions);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    // One typed-number pattern for every numeric setting — replaces the
    // mix of pickers, cycles and steppers that made the app feel inconsistent.
    function openNumberModal(title, current, suffix, onSet, opts = {}) {
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = title;
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'num-modal';
        wrap.innerHTML = `
            <div class="num-modal-row">
                <input type="number" class="num-modal-input" value="${current || ''}" inputmode="numeric">
                <span class="num-modal-suffix">${suffix || ''}</span>
            </div>
            <div class="modal-actions">
                <button class="btn-secondary">CANCEL</button>
                <button class="btn-primary">SET</button>
            </div>`;
        const input = wrap.querySelector('.num-modal-input');
        const setBtn = wrap.querySelectorAll('button')[1];
        // When the figure on offer is already right, accepting it is the whole
        // job — the button says so rather than making you retype the number.
        const relabel = () => {
            if (opts.confirmAt == null) return;
            const v = parseFloat(input.value);
            setBtn.innerText = (v === opts.confirmAt) ? `CONFIRM ${r1(v)}%` : 'SET';
        };
        relabel();
        input.addEventListener('input', relabel);
        wrap.querySelectorAll('button')[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); });
        const commit = () => {
            const v = parseFloat(input.value);
            if (!isNaN(v) && v >= (opts.min != null ? opts.min : 0.0001)) { triggerHaptic('heavy'); closeSelectModal(); onSet(v); }
        };
        wrap.querySelectorAll('button')[1].addEventListener('click', commit);
        input.addEventListener('keydown', e => { if (e.key === 'Enter') commit(); });
        list.appendChild(wrap);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
        setTimeout(() => { input.focus(); input.select(); }, 350);
    }

    // Native date picker in the same modal shell as openNumberModal
    function openDateModal(title, isoValue, onSet) {
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = title;
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'num-modal';
        wrap.innerHTML = `
            <div class="num-modal-row">
                <input type="date" class="date-modal-input" value="${isoValue}">
            </div>
            <div class="modal-actions">
                <button class="btn-secondary">CANCEL</button>
                <button class="btn-primary">SET</button>
            </div>`;
        const input = wrap.querySelector('.date-modal-input');
        wrap.querySelectorAll('button')[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); });
        wrap.querySelectorAll('button')[1].addEventListener('click', () => {
            if (!input.value) return;
            const [y, m, d] = input.value.split('-').map(Number);
            const ts = new Date(y, m - 1, d, 12, 0, 0).getTime();   // midday avoids TZ edge cases
            triggerHaptic('heavy');
            closeSelectModal();
            onSet(ts);
        });
        list.appendChild(wrap);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    // Names we've logged before, so you can attribute a cleaning to someone who
    // doesn't use the app themselves.
    const KNOWN_PEOPLE_KEY = 'codex_people_v1';
    function knownPeople() {
        try { return JSON.parse(localStorage.getItem(KNOWN_PEOPLE_KEY)) || []; } catch { return []; }
    }
    function rememberPerson(name) {
        if (!name) return;
        const list = knownPeople().filter(n => n.toLowerCase() !== name.toLowerCase());
        list.unshift(name);
        try { localStorage.setItem(KNOWN_PEOPLE_KEY, JSON.stringify(list.slice(0, 12))); } catch {}
    }

    // Adds a completion to the log. Always APPENDS — the old version overwrote
    // the latest entry, which silently destroyed history.
    function openLogDoneModal(cat, taskIdx) {
        const task = opsData[cat][taskIdx];
        const now = new Date();
        const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = 'LOG A CLEANING';
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'num-modal';
        const people = knownPeople();
        wrap.innerHTML = `
            <div class="logdone-field">
                <label>WHEN</label>
                <div class="logdone-quick">
                    <button class="lq active" data-day="0">TODAY</button>
                    <button class="lq" data-day="1">YESTERDAY</button>
                </div>
                <input type="date" class="date-modal-input logdone-date" value="${iso}">
            </div>
            <div class="logdone-field">
                <label>WHO</label>
                <input type="text" class="premium-text-input logdone-who" value="${(getDeviceName() || '').replace(/"/g,'&quot;')}" placeholder="Name" list="codex-people">
                <datalist id="codex-people">${people.map(p => `<option value="${p.replace(/"/g,'&quot;')}">`).join('')}</datalist>
            </div>
            <div class="modal-actions">
                <button class="btn-secondary">CANCEL</button>
                <button class="btn-primary">LOG IT</button>
            </div>`;
        const dateEl = wrap.querySelector('.logdone-date');
        wrap.querySelectorAll('.lq').forEach(b => {
            b.addEventListener('click', () => {
                triggerHaptic('light');
                wrap.querySelectorAll('.lq').forEach(x => x.classList.remove('active'));
                b.classList.add('active');
                const d = new Date();
                d.setDate(d.getDate() - parseInt(b.getAttribute('data-day')));
                dateEl.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            });
        });
        wrap.querySelectorAll('.modal-actions button')[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); });
        wrap.querySelectorAll('.modal-actions button')[1].addEventListener('click', () => {
            if (!dateEl.value) return;
            const [y, m, d] = dateEl.value.split('-').map(Number);
            const ts = new Date(y, m - 1, d, 12, 0, 0).getTime();
            const who = (wrap.querySelector('.logdone-who').value || '').trim();
            triggerHaptic('heavy');
            closeSelectModal();
            if (!task.log) task.log = [];
            task.log.push({ ts, by: who });                 // append, never replace
            task.log.sort((a, b) => a.ts - b.ts);
            if (task.log.length > 20) task.log.shift();
            task.lastCompleted = task.log[task.log.length - 1].ts;
            task.completed = true;
            if (Array.isArray(task.subtasks)) task.subtasks.forEach(s => s.done = true);
            rememberPerson(who);
            saveOps();
            renderOpsList();
            showToast(`Logged${who ? ' · ' + who : ''}`);
        });
        list.appendChild(wrap);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    function openAlertModal({ title = 'NOTICE', message, onClose }) {
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = title;
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const messageEl = document.createElement('div');
        messageEl.className = 'modal-message';
        messageEl.innerText = message;
        list.appendChild(messageEl);
        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        actions.innerHTML = `<button class="btn-primary">OK</button>`;
        actions.children[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); if (onClose) onClose(); });
        list.appendChild(actions);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    if (dragZone && dragHandle && modalContent) {
        const startDrag = (e) => { dragStartY = e.touches[0].clientY; isDragging = true; modalContent.style.transition = 'none'; };
        const moveDrag = (e) => {
            if(!isDragging) return;
            const deltaY = e.touches[0].clientY - dragStartY;
            if (deltaY > 0) { dragCurrentY = deltaY; modalContent.style.transform = `translateY(${dragCurrentY}px)`; }
        };
        const endDrag = () => {
            if(!isDragging) return;
            isDragging = false;
            modalContent.style.transition = 'transform 0.3s cubic-bezier(0.16, 1, 0.3, 1)';
            if (dragCurrentY > 100) closeSelectModal();
            else modalContent.style.transform = 'translateY(0)';
            dragCurrentY = 0;
        };

        dragZone.addEventListener('touchstart', startDrag, {passive: true});
        dragZone.addEventListener('touchmove', moveDrag, {passive: true});
        dragZone.addEventListener('touchend', endDrag);
        dragHandle.addEventListener('touchstart', startDrag, {passive: true});
        dragHandle.addEventListener('touchmove', moveDrag, {passive: true});
        dragHandle.addEventListener('touchend', endDrag);
    }

    // --- DB & VAULT (resilient: retry + localStorage cache fallback) ---
    const VAULT_CACHE_KEY = 'codex_vault_cache_v1';
    let vaultLive = false;  // true only when recipeVault reflects a successful live fetch

    // Safe to call before OPS has initialised — it simply does nothing then.
    function repaintBatchCards() {
        try {
            if (typeof window.renderOpsList === 'function') window.renderOpsList();
        } catch (e) { console.error('Batch card repaint failed:', e); }
    }

    async function loadVault() {
        showLoader("SYNCING CODEX…");
        const attempt = async () => {
            const res = await fetch(API_URL);
            if (!res.ok) throw new Error("Network error");
            return res.json();
        };
        const backoffs = [0, 600, 1500];  // 3 attempts total — catches Apps Script cold starts
        for (let i = 0; i < backoffs.length; i++) {
            try {
                if (backoffs[i]) await new Promise(r => setTimeout(r, backoffs[i]));
                const data = await attempt();
                recipeVault = {};
                data.forEach(row => {
                    if(!recipeVault[row.cocktailName]) recipeVault[row.cocktailName] = [];
                    let tag = row.categoryTag;
                    if (tag === 'static-ruby') {
                        const re = categorizeIngredient(row.ingredientName);
                        if (re === 'bitters-rust' || re === 'egg-silk') tag = re;
                    }
                    recipeVault[row.cocktailName].push({ name: row.ingredientName, amount: row.amount, color: tag, unit: row.unit });
                });
                normalisePctRows();
                vaultLive = true;
                try { localStorage.setItem(VAULT_CACHE_KEY, JSON.stringify(recipeVault)); } catch {}
                // Render OUTSIDE the network try/catch — a rendering bug must never
                // be reported as "offline", which sends you hunting the wrong problem.
                try { renderVault(); renderClarify(); } catch (renderErr) { console.error('Render failed:', renderErr); }
                // OPS renders from localStorage the moment the app opens, long
                // before this fetch lands — so its batch cards were built while
                // vaultLive was still false and got stuck showing "can't reach
                // the Codex". Re-render them now that the specs are actually here.
                repaintBatchCards();
                hideLoader();
                return;
            } catch (e) {
                console.error(`Sync attempt ${i + 1} failed:`, e);
            }
        }
        // All attempts failed — fall back to cached copy if we have one
        vaultLive = false;
        const lText = document.querySelector('.loader-text');
        try {
            const cached = localStorage.getItem(VAULT_CACHE_KEY);
            if (cached) {
                recipeVault = JSON.parse(cached);
                normalisePctRows();
                if (lText) lText.innerText = "OFFLINE — CACHED COPY";
                renderVault();
                try { renderClarify(); } catch {}
                repaintBatchCards();   // cached specs still beat an error message
                setTimeout(hideLoader, 1200);
                return;
            }
        } catch {}
        if (lText) lText.innerText = "OFFLINE MODE";
        setTimeout(hideLoader, 1500);
    }
    loadVault();

    function formatAmount(n) {
        return n.toFixed(1).replace(/\.0$/, '');
    }

    // ============ WHAT IT POURS AT ============
    // The build strength is not what you hand over. Ice adds water, and how much
    // depends on how it was made — so the headline figure is the glass, and the
    // build sits behind it. Weigh a drink before and after one day and you can
    // replace these with your own numbers.
    const METHOD_KEY = 'codex_method_v1';
    const METHODS = [
        { id: 'shaken',  label: 'SHAKEN',  dilution: 0.25 },
        { id: 'stirred', label: 'STIRRED', dilution: 0.20 },
        { id: 'built',   label: 'BUILT',   dilution: 0.10 },
        { id: 'poured',  label: 'POURED',  dilution: 0.05 }
    ];
    const readMethods = () => { try { return JSON.parse(localStorage.getItem(METHOD_KEY) || '{}') || {}; } catch { return {}; } };
    const methodOf = (drink) => {
        const saved = readMethods()[String(drink).toLowerCase()];
        return METHODS.find(m => m.id === saved)
            || (saved === 'neat' ? METHODS.find(m => m.id === 'poured') : null)   // NEAT retired
            || METHODS[0];
    };
    function setMethod(drink, id) {
        const all = readMethods();
        all[String(drink).toLowerCase()] = id;
        try { localStorage.setItem(METHOD_KEY, JSON.stringify(all)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }

    const normName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    // A clarified batch pours weaker than its build: the milk is in the bottle.
    function batchPourAbv(full) {
        const base = sectionAbv(full);
        const rows = recipeVault[full] || [];
        const milk = rows.filter(isClarifyRow).reduce((a, r) => a + (r.amount || 0), 0);
        const vol = rows.filter(r => !isDashCat(r.color) && !isToppedRow(r)).reduce((a, r) => a + (r.amount || 0), 0);
        const pct = (milk > 0 && vol > 0) ? base.pct * vol / (vol + milk) : base.pct;
        return { pct, missing: base.missing };
    }

    // Strength of one drink, following any batch line through to its own recipe.
    // Every number on the card, worked through with the real values. The point
    // is that you can check it, so it shows the arithmetic and not a summary.
    let mathsOpenFor = null;
    let expandedSpec = null;     // survives a re-render, unlike a DOM class
    let clarifyMathsFor = null;
    let abvSort = null;          // null | 'desc' | 'asc'

    // Local to this device on purpose — see the note in loadSeenSpecs.
    const SEEN_KEY = 'codex_seen_specs_v1';
    let seenSpecs = null;
    function loadSeenSpecs(allNames) {
        if (seenSpecs) return seenSpecs;
        try { seenSpecs = new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || 'null') || []); }
        catch { seenSpecs = new Set(); }
        // First run records everything silently. Without this, upgrading would
        // paint a NEW pill on every drink you already know.
        if (!localStorage.getItem(SEEN_KEY)) {
            (allNames || []).forEach(n => seenSpecs.add(n));
            try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seenSpecs])); } catch {}
        }
        return seenSpecs;
    }
    function markSpecSeen(name) {
        if (!seenSpecs || seenSpecs.has(name)) return;
        seenSpecs.add(name);
        try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seenSpecs])); } catch {}
    }
    const HALVLITER_ML = 500, BEER_ABV = 4.7;
    function mathsBlock(cocktail, a, m, glass, topped) {
        if (mathsOpenFor !== cocktail) {
            return `<button class="maths-toggle" data-drink="${cocktail}">SHOW THE MATHS</button>`;
        }
        const row = (l, r) => `<div class="mq-row"><span>${l}</span><b>${r}</b></div>`;
        let h = `<div class="maths">`;
        h += `<div class="mq-head">VOLUME</div>`;
        a.counted.forEach(c => h += row(c.name + (c.share ? `<i>${c.share}</i>` : ''), `${r1(c.amt)} ml`));
        h += row('<b>total</b>', `${r1(a.vol)} ml`);
        a.skipped.forEach(c => h += `<div class="mq-note">${c.name} \u00b7 ${c.note}, not counted as volume</div>`);
        if (topped) h += `<div class="mq-note">${a.topped.join(', ')} topped, so the volume is unknown</div>`;

        h += `<div class="mq-head">ALCOHOL</div>`;
        a.counted.forEach(c => {
            // A batch's strength is itself worked out — show that sum rather
            // than asserting a number and expecting it to be taken on trust.
            const sub = a.subOf[c.name];
            if (sub) {
                const inner = specAbv(sub.key);
                h += `<div class="mq-sub">`;
                inner.counted.forEach(ic =>
                    h += row(`${ic.name} ${r1(ic.amt)} \u00d7 ${r1(ic.abv)}%`, `${(ic.amt * ic.abv / 100).toFixed(1)} ml`));
                h += row(`${inner.alc.toFixed(1)} \u00f7 ${r1(inner.vol)}`, `${r1(inner.pct)}%`);
                h += `</div>`;
            }
            h += row(`${c.name} ${r1(c.amt)} \u00d7 ${r1(c.abv)}%`, `${(c.amt * c.abv / 100).toFixed(1)} ml`);
        });
        h += row('<b>total</b>', `${a.alc.toFixed(1)} ml`);

        h += `<div class="mq-head">STRENGTH</div>`;
        h += row(`${a.alc.toFixed(1)} \u00f7 ${r1(a.vol)}`, `${r1(a.pct)}%`);
        if (!topped) h += row(`${m.label} dilutes ${Math.round(m.dilution * 100)}%`, `${r1(glass)}%`);

        if (!topped) {
            const beer = HALVLITER_ML * BEER_ABV / 100;
            h += `<div class="mq-head">IN THE GLASS</div>`;
            h += row('alcohol poured', `${a.alc.toFixed(1)} ml`);
            h += row(`a 0.5 L at ${BEER_ABV}%`, `${beer.toFixed(1)} ml`);
            h += row('<b>that is</b>', `${(a.alc / beer).toFixed(1)} \u00d7 a halvliter`);
            h += `<div class="mq-note">Dilution changes how strong it tastes, never how much alcohol is in it.</div>`;
        }
        h += `<button class="maths-toggle open" data-drink="${cocktail}">HIDE THE MATHS</button></div>`;
        return h;
    }

    function specAbv(cocktail) {
        const rows = recipeVault[cocktail] || [];
        const sections = Object.keys(recipeVault).filter(k => k.startsWith(cocktail + ' \u2014 '));
        let vol = 0, alc = 0;
        const subOf = {};
        const guessed = [], odd = [], oddNames = [], topped = [], counted = [], skipped = [];
        rows.forEach(r => {
            if (isToppedRow(r)) { topped.push(r.name); return; }
            const amt = r.amount || 0;
            if (!amt || isDashCat(r.color)) {
                if (isDashCat(r.color)) skipped.push({ name: r.name, note: `${amt || 0} ${r.unit || 'dash'}` });
                return;
            }
            const sec = sections.find(k => normName(r.name).includes(normName(k.split(' \u2014 ').pop())));
            let abv;
            if (sec) {
                const sub = batchPourAbv(sec);
                abv = sub.pct;
                sub.missing.forEach(m => guessed.push(m));
                subOf[r.name] = { key: sec, pct: sub.pct };
            } else {
                const sh = shelfLookup(r.name);
                const real = sh && typeof sh.abv === 'number' && !sh.abvAuto;
                abv = real ? sh.abv : (shelfDefaultAbvs[r.color] || 0);
                if (!real && (shelfDefaultAbvs[r.color] || 0) > 0) guessed.push(r.name);
                // A category that means 0% carrying a real figure is a mistake
                // someone made, not a bottle — worth saying out loud.
                else if ((shelfDefaultAbvs[r.color] || 0) === 0 && sh.abv > 0) { odd.push(`${r.name} at ${r1(sh.abv)}%`); oddNames.push(r.name); }
            }
            vol += amt; alc += amt * abv;
            const pct = pctFromUnit(r.unit);
            counted.push({ name: r.name, amt, abv,
                share: pct != null ? `${r1(pct)}% of a ${getIngBottleSize(r.name, r.color)} ml bottle` : '' });
        });
        return { pct: vol > 0 ? alc / vol : 0, vol, alc: alc / 100, subOf,
                 missing: [...new Set(guessed)], odd: [...new Set(odd)], oddNames: [...new Set(oddNames)], topped, counted, skipped };
    }

    function renderVaultContent(container, cocktail, subBatches, round) {
        container.innerHTML = '';
        const mainIngs = (vaultFilter === 'mocktails' || vaultFilter === 'u21') ? [] : (recipeVault[cocktail] || []);

        if (mainIngs.length > 0) {
            const mainSection = document.createElement('div');
            mainSection.className = 'vault-main-section';
            let html = '';
            mainIngs.forEach(ing => {
                html += `<div class="result-row ${ing.color}"><span class="ing-name">${ing.name}</span>`;
                if (isToppedRow(ing)) {
                    html += `<span class="ing-amount">top</span></div>`;
                } else if (isClarifyRow(ing)) {
                    html += `<span class="ing-amount">${Math.round((ing.amount || 0) * round)}ml <span class="unit-note">clarify</span></span></div>`;
                } else if (isDashCat(ing.color)) {
                    html += `<span class="ing-amount">${Math.round((ing.amount || 0) * round)} ${ing.unit || 'dash'}</span></div>`;
                } else if (pctFromUnit(ing.unit) != null) {
                    html += `<span class="ing-amount">${r1(pctFromUnit(ing.unit))}%`
                          + `<span class="vt-sub"> \u00b7 ${formatAmount(ing.amount * round)}ml</span></span></div>`;
                } else {
                    html += `<span class="ing-amount">${formatAmount(ing.amount * round)}ml</span></div>`;
                }
            });
            // Total yield for the round (static items excluded — dashes aren't volume)
            const mainTotal = mainIngs
                .filter(i => !isDashCat(i.color) && !isToppedRow(i))
                .reduce((s, i) => s + (i.amount || 0) * round, 0);
            if (mainTotal > 0) {
                const perDrink = round > 0 ? mainTotal / round : mainTotal;
                html += `<div class="result-row vault-total-row"><span class="ing-name">TOTAL</span><span class="ing-amount">${formatAmount(mainTotal)}ml<span class="vt-sub"> · ${formatAmount(perDrink)}ml each</span></span></div>`;
                const a = specAbv(cocktail);
                if (a.pct > 0) {
                    const m = methodOf(cocktail);
                    // A drink that gets topped has no knowable strength from the
                    // spec alone — quoting one would be worse than quoting none.
                    const open = a.topped.length > 0;
                    const glass = a.pct / (1 + m.dilution);
                    html += `<div class="result-row vault-method-row"><span class="ing-name">METHOD</span>`
                          + `<span class="ing-amount"><button class="abv-method" data-drink="${cocktail}">${m.label}</button></span></div>`
                          + `<div class="result-row vault-abv-row"><span class="ing-name">ABV</span><span class="ing-amount">`
                          + (open
                              ? `${r1(a.pct)}%<span class="vt-sub"> · ${a.topped[0].toLowerCase()} not counted</span>`
                              : `${r1(a.pct)}%<span class="vt-sub"> \u2192 ${r1(glass)}% diluted</span>`)
                          + `</span></div>`;
                    const notes = [];
                    // Each name is the way to fix it — a picker in between is
                    // friction, and silly when only one thing is flagged.
                    const chip = (n) => `<button class="abv-fix" data-ing="${String(n).replace(/"/g, '&quot;')}">${n}</button>`;
                    if (open) notes.push(`give ${a.topped.join(' and ')} a measure in ml and this counts it`);
                    if (a.missing.length) notes.push(`${a.missing.map(chip).join(' ')} on a guessed strength`);
                    if (a.oddNames.length) notes.push(`${a.oddNames.map(chip).join(' ')} \u2014 the category says 0%, check it`);
                    if (notes.length) html += `<div class="vault-abv-note">${notes.join(' \u00b7 ')}</div>`;
                    html += mathsBlock(cocktail, a, m, glass, open);
                }
            }
            mainSection.innerHTML = html;
            mainSection.querySelector('.abv-method')?.addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                const drink = e.target.getAttribute('data-drink');
                openSelectModal('HOW IS IT MADE', METHODS.map(m => ({
                    label: `${m.label}   +${Math.round(m.dilution * 100)}% water`
                         + (methodOf(drink).id === m.id ? '   \u2713' : ''),
                    value: m.id
                })), (id) => { setMethod(drink, id); renderVault(); });
            });
            mainSection.querySelectorAll('.abv-fix').forEach(btn => btn.addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                openIngredientStrength(btn.getAttribute('data-ing'), renderVault);
            }));
            mainSection.querySelector('.maths-toggle')?.addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                const drink = e.currentTarget.getAttribute('data-drink');
                mathsOpenFor = (mathsOpenFor === drink) ? null : drink;
                renderVault();
            });
            container.appendChild(mainSection);
        }

        if (subBatches.length > 0) {
            if (mainIngs.length > 0) {
                const divider = document.createElement('div');
                divider.className = 'vault-divider';
                container.appendChild(divider);
            }

            subBatches.forEach(sbName => {
                const sbIngs = recipeVault[sbName] || [];
                if (sbIngs.length === 0) return;
                const label = isStandaloneName(sbName)
                    ? standaloneLabel(sbName)
                    : sbName.replace(cocktail + ' — ', '');

                // Batches are built BY THE BOTTLE (stored amounts are a ratio, pour set
                // to taste) so they always render at bottle scale. Alternate recipes
                // like a Mocktail are made per serve and scale with SERVES instead.
                const isBatch = isBatchSection(label) || isStandaloneName(sbName);
                const ratioSum = sbIngs.filter(i => !isDashCat(i.color) && !isToppedRow(i))
                                       .reduce((s, i) => s + (i.amount || 0), 0);
                const bottleML = getBatchSize(sbName);
                const mode = getBatchMode(sbName);
                const factor = !isBatch
                    ? round                                            // per-serve recipe
                    : ((mode === 'bottle' || ratioSum <= 0) ? 1 : (bottleML / ratioSum));

                const mainRef = mainIngs.find(i => i.name === label);
                const measured = getBatchYield(sbName);
                const perBottle = measured > 0 ? measured
                    : (ratioSum > 0 ? Math.round(ratioSum * factor) : bottleML);

                const section = document.createElement('div');
                section.className = 'vault-subbatch' + (isBatch ? '' : ' vault-altrecipe')
                    + (isU21Section(label) ? ' vault-u21' : '');
                const sectionTitle = isMocktailSection(label) ? getMocktailName(cocktail)
                    : (isU21Section(label) ? '18+ VERSION' : label);
                let html = `<h4 class="vault-subbatch-title">${sectionTitle.toUpperCase()}` +
                    (isBatch
                        ? `<button class="sb-size" data-batch="${sbName.replace(/"/g, '&quot;')}" aria-label="Bottle size for ${label}">${bottleML}ml</button>`
                        : `<span class="vault-yield-label">PER SERVE</span>`) + `</h4>`;
                sbIngs.forEach(ing => {
                    let amtHtml;
                    if (isToppedRow(ing)) {
                        amtHtml = 'top';
                    } else if (isClarifyRow(ing)) {
                        amtHtml = `${formatAmount(Math.round((ing.amount || 0) * factor))}ml <span class="unit-note">clarify</span>`;
                    } else if (isDashCat(ing.color)) {
                        amtHtml = `${ing.amount || 0} ${ing.unit || 'dash'}`;
                    } else if (pctFromUnit(ing.unit) != null) {
                        amtHtml = `${r1(pctFromUnit(ing.unit))}%<span class="unit-note">${formatAmount(Math.round((ing.amount || 0) * factor))}ml</span>`;
                    } else {
                        amtHtml = `${formatAmount(Math.round((ing.amount || 0) * factor))}ml`;
                    }
                    html += `<div class="subbatch-row ${ing.color}"><span class="ing-name">${ing.name}</span><span class="ing-amount">${amtHtml}</span></div>`;
                });
                // Fixed bottle-worth: doesn't move with SERVES (batches only)
                if (isBatch && mainRef && mainRef.amount > 0) {
                    const cocktails = Math.floor(perBottle / mainRef.amount);
                    html += `<div class="sb-worth">${measured > 0 ? 'Yields' : '1 bottle'} ${perBottle}ml = ${cocktails} cocktails at ${formatAmount(mainRef.amount)}ml${measured > 0 ? ' <span class="sb-measured">measured</span>' : ''}</div>`;
                }
                section.innerHTML = html;
                const sizeBtn = section.querySelector('.sb-size');
                if (sizeBtn) sizeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    triggerHaptic('light');
                    openNumberModal('BOTTLE SIZE', bottleML, 'ml', (ml) => {
                        setBatchSize(sbName, ml);
                        renderVaultContent(container, cocktail, subBatches, round);
                    });
                });
                container.appendChild(section);
            });
        }
    }

    let vaultFilter = 'all';
    let vaultQuery = '';

    // The way back for anything taken off the menu. Last row, out of the way,
    // only there when something is actually hidden.
    function appendOffMenuRow(list, offMenu) {
        if (!offMenu || !offMenu.length) return;
        const row = document.createElement('div');
        row.className = 'off-menu-row';
        row.innerHTML = `<span>Off menu</span><span class="om-n">${offMenu.length}</span>`;
        row.addEventListener('click', () => {
            triggerHaptic('light');
            openSelectModal('OFF MENU', offMenu.map(n => ({ label: n, value: n })), (name) => {
                toggleHiddenSpec(name);
                renderVault();
                if (typeof renderOpsList === 'function') renderOpsList();
                showToast(`${name} back on the menu`);
            });
        });
        list.appendChild(row);
    }

    function renderVault() {
        const list = document.getElementById('managed-vault-list');
        if (!list) return;
        list.innerHTML = '';
        const specs = Object.keys(recipeVault);
        if (specs.length === 0) {
            list.innerHTML = vaultLive
                ? '<div class="empty-state"><p>No specs yet.</p><span>Tap ＋ beside the filters to add your first cocktail.</span></div>'
                : '<div class="empty-state"><p>Can\'t reach the Codex.</p><span>No cached copy on this device yet — pull down to refresh.</span></div>';
            return;
        }

        const catOrder = { 'amber-glow': 1, 'neon-cyan': 2, 'juice-glow': 3, 'magenta-glow': 4, 'coffee-dark': 5, 'puree-mango': 6, 'soda-fizz': 7, 'mixer-fizz': 7, 'bitters-rust': 8, 'tincture-herb': 9, 'egg-silk': 10, 'static-ruby': 11 };
        // --- FILTER + SEARCH ---
        const q = (vaultQuery || '').toLowerCase().trim();
        const specHasMocktail = (name) => specs.some(s => s.startsWith(name + ' — ') && isMocktailSection(s.slice(name.length + 3)));
        const matchesQuery = (name) => {
            if (!q) return true;
            if (name.toLowerCase().includes(q)) return true;
            if (getMocktailName(name).toLowerCase().includes(q)) return true;
            // search ingredients too — "what uses Tia Maria?"
            const related = [name, ...specs.filter(s => s.startsWith(name + ' — '))];
            return related.some(r => (recipeVault[r] || []).some(i => (i.name || '').toLowerCase().includes(q)));
        };

        let mains = specs.filter(s => !s.includes(' — '));
        let standalones = specs.filter(s => isStandaloneName(s));
        if (vaultFilter === 'mocktails') { mains = mains.filter(specHasMocktail); standalones = []; }
        else if (vaultFilter === 'u21') {
            mains = mains.filter(n => specs.some(s => s.startsWith(n + ' — ') && isU21Section(s.slice(n.length + 3))));
            standalones = [];
        }
        else if (vaultFilter === 'batches') { mains = []; }
        const offMenu = specs.filter(s => !s.includes(' — ') && isHiddenSpec(s));
        mains = mains.filter(n => !isHiddenSpec(n));
        mains = mains.filter(matchesQuery);
        standalones = standalones.filter(matchesQuery);
        const orphans = (vaultFilter === 'batches' || vaultFilter === 'mocktails' || vaultFilter === 'u21') ? [] :
            specs.filter(s => s.includes(' — ') && !isStandaloneName(s)
                && !specs.some(m => !m.includes(' — ') && s.startsWith(m + ' — ')))
                 // a batch whose drink is off the menu goes with it
                 .filter(s => !isHiddenSpec(s.slice(0, s.lastIndexOf(' — '))))
                 .filter(matchesQuery);
        // These used to be dropped on the floor here, which hid every standalone
        // batch everywhere and left the BATCHES chip permanently empty.
        let toRender = [...mains, ...orphans, ...standalones];
        const strengthOf = {};
        if (abvSort) {
            const rankable = [], unrankable = [];
            toRender.forEach(n => {
                if (isStandaloneName(n)) { unrankable.push(n); return; }
                const a = specAbv(n);
                if (!(a.pct > 0) || a.topped.length) { unrankable.push(n); return; }
                strengthOf[n] = a.pct / (1 + methodOf(n).dilution);
                rankable.push(n);
            });
            rankable.sort((x, y) => abvSort === 'desc'
                ? strengthOf[y] - strengthOf[x] : strengthOf[x] - strengthOf[y]);
            toRender = [...rankable, ...unrankable];
        }
        const seen = loadSeenSpecs(Object.keys(recipeVault || {}).filter(k => !k.includes(' \u2014 ')));

        // Order: Twists → Signature → Classics → Batches, alphabetical inside each
        const GROUP_RANK = { twist: 0, signature: 1, classic: 2, batches: 3 };
        if (!abvSort) toRender.sort((a, b) => {
            const ga = isStandaloneName(a) ? 'batches' : getDrinkType(a);
            const gb = isStandaloneName(b) ? 'batches' : getDrinkType(b);
            return (GROUP_RANK[ga] ?? 9) - (GROUP_RANK[gb] ?? 9) || a.localeCompare(b);
        });
        let lastGroup = null;

        // Filter/search produced nothing (the vault itself isn't empty)
        if (toRender.length === 0) {
            list.innerHTML = `<div class="empty-state"><p>Nothing matches.</p><span>${q ? 'Try a different search term.' : 'No specs in this category yet.'}</span></div>`;
            appendOffMenuRow(list, offMenu);
            return;
        }

        toRender.forEach(cocktail => {
            recipeVault[cocktail].sort((a, b) => (catOrder[a.color] || 20) - (catOrder[b.color] || 20));
            let subBatches = specs.filter(s => s.startsWith(cocktail + ' — '));
            // In the MOCKTAILS view, show only the mocktail recipe — you're asking
            // "what can I make for someone not drinking", not for the spirit version.
            if (vaultFilter === 'mocktails') {
                subBatches = subBatches.filter(s => isMocktailSection(s.slice(cocktail.length + 3)));
            } else if (vaultFilter === 'u21') {
                subBatches = subBatches.filter(s => isU21Section(s.slice(cocktail.length + 3)));
            }
            // Fixed reading order — you always want the spirit batch first.
            const SECTION_RANK = (n) => {
                const l = (isStandaloneName(n) ? standaloneLabel(n) : n.replace(cocktail + ' — ', '')).toLowerCase();
                if (/spirit/.test(l)) return 1;
                if (/juice/.test(l)) return 2;
                if (/espresso|coffee/.test(l)) return 3;
                if (/clarified/.test(l)) return 4;
                if (/cream/.test(l)) return 5;
                if (/^18\+|u21/.test(l)) return 5;
                if (/mocktail/.test(l)) return 6;
                return 7;
            };
            // Pull in any standalone batch this cocktail references from MAIN
            (recipeVault[cocktail] || []).forEach(ing => {
                const ref = `${STANDALONE_OWNER} — ${ing.name}`;
                if (recipeVault[ref] && !subBatches.includes(ref)) subBatches.push(ref);
            });
            subBatches.forEach(sb => recipeVault[sb].sort((a, b) => (catOrder[a.color] || 20) - (catOrder[b.color] || 20)));

            // Group header whenever the drink type changes (batches keep their own)
            const grpKey = abvSort
                ? (strengthOf[cocktail] != null ? 'ranked' : 'unranked')
                : (isStandaloneName(cocktail) ? 'batches' : getDrinkType(cocktail));
            if (grpKey !== lastGroup) {
                const gh = document.createElement('div');
                gh.className = 'vault-batches-header';
                const count = abvSort
                    ? toRender.filter(n => (strengthOf[n] != null) === (grpKey === 'ranked')).length
                    : toRender.filter(n => (isStandaloneName(n) ? 'batches' : getDrinkType(n)) === grpKey).length;
                const label = grpKey === 'ranked' ? (abvSort === 'desc' ? 'STRONGEST FIRST' : 'WEAKEST FIRST')
                            : grpKey === 'unranked' ? 'NO STRENGTH YET'
                            : grpKey === 'batches' ? 'BATCHES' : DRINK_TYPE_LABELS[grpKey];
                gh.innerHTML = `${label}<span class="grp-count">${count}</span>`;
                list.appendChild(gh);
                lastGroup = grpKey;
            }
            subBatches.sort((a, b) => SECTION_RANK(a) - SECTION_RANK(b) || a.localeCompare(b));

            const id = cocktail.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '');

            const vItem = document.createElement('div');
            vItem.className = 'vault-item' + (expandedSpec === cocktail ? ' expanded' : '');

            const header = document.createElement('div');
            header.className = 'vault-header';
            const displayName = isStandaloneName(cocktail) ? standaloneLabel(cocktail)
                : (vaultFilter === 'mocktails' ? getMocktailName(cocktail) : cocktail);
            // Quiet variant markers — only shown when the drink actually has them
            const hasMocktail = specs.some(s => s.startsWith(cocktail + ' — ') && isMocktailSection(s.slice(cocktail.length + 3)));
            const hasU21 = specs.some(s => s.startsWith(cocktail + ' — ') && isU21Section(s.slice(cocktail.length + 3)));
            const isNewSpec = !isStandaloneName(cocktail) && !seen.has(cocktail);
            const pills =
                (hasMocktail ? `<span class="variant-pill vp-mock" aria-label="Has a mocktail version">0%</span>` : '') +
                (hasU21 ? `<span class="variant-pill vp-18" aria-label="Has an 18+ version">18+</span>` : '') +
                (isNewSpec ? `<span class="variant-pill vp-new" aria-label="Added since you last looked">NEW</span>` : '');
            header.innerHTML = `<span class="cocktail-title">${displayName}</span>${pills}`
                + (abvSort && strengthOf[cocktail] != null
                    ? `<span class="vault-rank-abv">${r1(strengthOf[cocktail])}%</span>` : '')
                + `<button class="row-more" aria-label="Actions for ${displayName}">⋯</button>`;
            header.querySelector('.row-more').addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                if (typeof window.openActionSheet === 'function') window.openActionSheet(cocktail);
            });
            vItem.appendChild(header);

            const details = document.createElement('div');
            details.className = 'vault-details';
            details.id = `details-${id}`;

            const content = document.createElement('div');
            content.className = 'vault-content';

            const mult = document.createElement('div');
            mult.className = 'service-multiplier';
            mult.onclick = (e) => e.stopPropagation();
            mult.innerHTML = `
                <span class="text-sm fw-bold text-muted">SERVES:</span>
                <div class="stepper-control mini-stepper" style="width: auto;">
                    <button class="stepper-btn" data-action="round-minus">−</button>
                    <span class="stepper-value">1</span>
                    <button class="stepper-btn" data-action="round-plus">+</button>
                </div>
            `;
            details.appendChild(mult);

            details.appendChild(content);
            vItem.appendChild(details);

            renderVaultContent(content, cocktail, subBatches, 1);

            const getRound = () => parseInt(mult.querySelector('.stepper-value').innerText) || 1;

            mult.querySelector('[data-action="round-minus"]').addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                const valEl = mult.querySelector('.stepper-value');
                const current = getRound();
                if (current > 1) {
                    valEl.innerText = current - 1;
                    renderVaultContent(content, cocktail, subBatches, current - 1);
                }
            });
            mult.querySelector('[data-action="round-plus"]').addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                const valEl = mult.querySelector('.stepper-value');
                const next = getRound() + 1;
                valEl.innerText = next;
                renderVaultContent(content, cocktail, subBatches, next);
            });

            // Tap toggles expand. Actions live on the ⋯ button — no hidden long-press.
            vItem.addEventListener('click', (e) => {
                if (e.target.closest('button') || e.target.closest('input')) return;
                triggerHaptic('light');
                const wasOpen = expandedSpec === cocktail;
                // One at a time, like the preps in LAB. A spec can be long, so
                // closing one above the tapped card would yank the page out from
                // under your thumb — measure the shift and scroll it back.
                const before = vItem.getBoundingClientRect().top;
                list.querySelectorAll('.vault-item.expanded').forEach(el => el.classList.remove('expanded'));
                expandedSpec = wasOpen ? null : cocktail;
                if (!wasOpen && isNewSpec) { markSpecSeen(cocktail); header.querySelector('.vp-new')?.remove(); }
                if (!wasOpen) vItem.classList.add('expanded');
                if (wasOpen) mathsOpenFor = null;
                const scroller = vItem.closest('.scroll-area, .content-area') || document.scrollingElement;
                const shift = vItem.getBoundingClientRect().top - before;
                if (scroller && Math.abs(shift) > 1) scroller.scrollTop += shift;
            });
            list.appendChild(vItem);
        });
        appendOffMenuRow(list, offMenu);
        // Auto-seed the shelf data layer (UI removed; data powers autocomplete + category overrides)
        if (typeof autoSeedShelf === 'function') autoSeedShelf();
        if (typeof renderShelf === 'function') renderShelf();
    }

    document.getElementById('vault-search')?.addEventListener('input', (e) => {
        vaultQuery = e.target.value;
        renderVault();
    });
    // Off, then strongest, then weakest, then off. Composes with whichever
    // filter is active, so "strongest mocktails" is two taps.
    document.getElementById('vault-sort')?.addEventListener('click', (e) => {
        triggerHaptic('light');
        abvSort = abvSort === null ? 'desc' : abvSort === 'desc' ? 'asc' : null;
        const b = e.currentTarget;
        b.classList.toggle('active', abvSort !== null);
        b.innerText = abvSort === 'desc' ? 'ABV \u2193' : abvSort === 'asc' ? 'ABV \u2191' : 'ABV';
        renderVault();
    });

    document.querySelectorAll('.vault-filter').forEach(btn => {
        btn.addEventListener('click', () => {
            triggerHaptic('light');
            document.querySelectorAll('.vault-filter').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            vaultFilter = btn.getAttribute('data-filter');
            renderVault();
        });
    });

    // --- HOUSE PREPARATIONS ---
    // One editable list. Every prep is a set of PARTS, one of which is the BASE:
    // the thing you actually have in front of you. You enter how much of it you
    // have and everything else scales off that. Preps carrying a baseBrix derive
    // their water from the Brix target instead of a stored ratio, because honey
    // and agave are not a fixed ratio.
    const PREP_RUNS_KEY = 'codex_prep_runs_v1';  // synced: what each make covered
    const PREPS_KEY     = 'codex_preps_v1';      // synced, shared with the team
    const PREP_BASE_KEY = 'codex_prep_base_v1';  // last picked base amount, per device

    const SEED_PREPS = [
        { id: 'p_demerara', name: 'Demerara Syrup', order: 1, brix: 60, baseBrix: 100, baseIdx: 0, baseDefault: 1000,
          parts: [{ amt: 1500, unit: 'g', ing: 'Demerara sugar' }, { amt: 1000, unit: 'g', ing: 'Hot water' }],
          method: 'Hot water from the tap, stir until fully dissolved.' },
        { id: 'p_honey', name: 'Honey Syrup', order: 2, brix: 65.5, baseBrix: 80, baseIdx: 0, baseDefault: 1000,
          parts: [{ amt: 1000, unit: 'g', ing: 'Honey' }],
          method: 'Hot water from the tap. Honey varies by jar — measure and correct below.' },
        { id: 'p_agave', name: 'Agave Syrup', order: 3, brix: 65.5, baseBrix: 75, baseIdx: 0, baseDefault: 1000,
          parts: [{ amt: 1000, unit: 'g', ing: 'Agave' }],
          method: 'Hot water from the tap. Agave varies — measure and correct below.' },
        { id: 'p_saline', name: 'Saline solution', order: 4, strength: '20%', baseIdx: 0, baseDefault: 20,
          parts: [{ amt: 20, unit: 'g', ing: 'Salt' }, { amt: 80, unit: 'g', ing: 'Water' }],
          method: 'By weight, not volume. Stir until it goes clear.' },
        { id: 'p_tincture', name: 'Spicy Tincture', order: 5, strength: '48H', baseIdx: 4, baseDefault: 500,
          parts: [{ amt: 2, unit: 'g', ing: 'Dried jalapeño' }, { amt: 1, unit: 'g', ing: 'Dried habanero' },
                  { amt: 1, unit: 'ea', ing: 'Carolina Reaper (whole)', locked: true },
                  { amt: 1, unit: 'ea', ing: 'Ghost pepper (whole)', locked: true },
                  { amt: 500, unit: 'ml', ing: 'Absolut vodka' }],
          method: '48h maceration, then strain. Whole peppers stay locked when scaling — heat does not scale linearly.' }
    ];

    let prepsData = {};              // id -> prep
    const openPreps = new Set();     // ids currently expanded — several may be open
    let editingPrep = null;          // prep object being edited, or null

    const readPreps = () => {
        try { return JSON.parse(localStorage.getItem(PREPS_KEY) || '{}') || {}; } catch { return {}; }
    };
    function loadPreps() {
        prepsData = readPreps();
        // Seed once, then it is fully yours — edits and deletes stick.
        if (!Object.keys(prepsData).length && !localStorage.getItem(PREPS_KEY)) {
            SEED_PREPS.forEach(p => { prepsData[p.id] = JSON.parse(JSON.stringify(p)); });
            savePreps();
        }
        if (deriveBaseBrix()) savePreps();
        if (fixSalineMethod()) savePreps();
        if (addIrishCaramel()) savePreps();
    }

    // Added once. Delete them and they stay deleted.
    const IRISH_SEEDED_KEY = 'codex_preps_irish_v1';
    function addIrishCaramel() {
        if (localStorage.getItem(IRISH_SEEDED_KEY)) return false;
        try { localStorage.setItem(IRISH_SEEDED_KEY, '1'); } catch {}
        let added = false;
        // Anchored on the Tullamore, because the recipe is one bottle and half
        // a batch is half a bottle.
        if (!prepsData['p_irish_coffee']) {
            prepsData['p_irish_coffee'] = {
                id: 'p_irish_coffee', name: 'Irish Caramel \u2014 Coffee Batch',
                order: 6, baseIdx: 2, baseDefault: 700, serveMl: 140,
                parts: [{ amt: 1750, unit: 'ml', ing: 'Black coffee' },
                        { amt: 500,  unit: 'ml', ing: 'Farin syrup (1:1)' },
                        { amt: 700,  unit: 'ml', ing: 'Tullamore Cafe Honey' }],
                method: 'One bottle of Tullamore is a full batch. Pour 140 ml a serve, a bit over the line.'
            };
            added = true;
        }
        if (!prepsData['p_irish_cream']) {
            prepsData['p_irish_cream'] = {
                id: 'p_irish_cream', name: 'Irish Caramel \u2014 Caramel Cream',
                order: 7, baseIdx: 0, baseDefault: 100,
                parts: [{ amt: 100, unit: 'ml', ing: 'Kremgull' },
                        { amt: 140, unit: 'ml', ing: 'Kremfl\u00f8te' }],
                method: 'Kremgull to the black line, top with cream. Poured till it covers, like an Irish coffee \u2014 so no serve size. HOLD one side to dial the other.'
            };
            added = true;
        }
        return added;
    }

    // The seeded saline note used to spell out "20g salt to 80g water", which
    // went wrong as soon as you scaled it. Rewrite that exact sentence only.
    const OLD_SALINE_METHOD = '20g salt to 80g water by weight. Stir until clear.';
    function fixSalineMethod() {
        let changed = false;
        Object.values(prepsData).forEach(p => {
            if (p && p.method === OLD_SALINE_METHOD) {
                p.method = 'By weight, not volume. Stir until it goes clear.';
                changed = true;
            }
        });
        return changed;
    }

    // Preps saved before the strength field existed know their own answer: a
    // two-part syrup stores how much base and how much water the house recipe
    // uses, and its target Bx. Those three fix the base ingredient's own
    // strength exactly — demerara works out to 100, no guessing — so anything
    // made before the field arrived gets its setter back instead of staying a
    // flat parts list. Already-filled preps are left alone.
    function deriveBaseBrix() {
        let changed = false;
        Object.values(prepsData).forEach(p => {
            if (p.baseBrix || !(p.brix > 0)) return;
            const parts = p.parts || [];
            if (parts.length !== 2) return;
            const bi = p.baseIdx || 0;
            const base = parts[bi], water = parts[bi === 0 ? 1 : 0];
            if (!base || !water || !(base.amt > 0) || !(water.amt > 0)) return;
            if (!/water/i.test(String(water.ing || ''))) return;
            if (base.unit !== water.unit) return;
            const bb = p.brix * (base.amt + water.amt) / base.amt;
            if (!(bb > p.brix) || bb > 100.5) return;
            p.baseBrix = Math.min(100, r1(bb));
            changed = true;
        });
        return changed;
    }
    function savePreps() {
        try { localStorage.setItem(PREPS_KEY, JSON.stringify(prepsData)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    // Some preps are poured till they cover, not measured out — the cream float
    // on an Irish coffee has no millilitre. So the app refuses to guess and
    // keeps what a real make covered instead. Newest first, ten kept.
    const readPrepRuns = () => {
        try { return JSON.parse(localStorage.getItem(PREP_RUNS_KEY) || '{}') || {}; } catch { return {}; }
    };
    function logPrepRun(id, made, unit, covered) {
        const all = readPrepRuns();
        all[id] = [{ ts: Date.now(), made: Math.round(made), unit, covered }, ...(all[id] || [])].slice(0, 10);
        try { localStorage.setItem(PREP_RUNS_KEY, JSON.stringify(all)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    function prepRunNote(id) {
        const runs = (readPrepRuns()[id] || []).filter(r => r.covered > 0);
        if (!runs.length) return '';
        const last = runs[0];
        const ns = runs.map(r => r.covered);
        const lo = Math.min(...ns), hi = Math.max(...ns);
        return runs.length > 1 && lo !== hi
            ? `LAST MAKE COVERED ${last.covered} \u2014 USUALLY ${lo}\u2013${hi}`
            : `LAST MAKE COVERED ${last.covered}`;
    }

    const prepList = () => Object.values(prepsData)
        .sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name)));

    // Weight in, weight out. 1g of water is 1ml; everything else gets weighed.
    const fmtAmt = (n, unit) => {
        const u = unit || '';
        const v = (u === 'g' || u === 'ml') ? Math.round(n) : (Math.round(n * 10) / 10);
        return u ? `${v} ${u}` : `${v}`;
    };
    const fmtG = fmtAmt;
    const basePart = (p) => (p.parts || [])[p.baseIdx || 0] || { amt: 1, unit: 'g', ing: '' };
    const baseAmountFor = (p) => {
        try {
            const m = JSON.parse(localStorage.getItem(PREP_BASE_KEY)) || {};
            if (m[p.id] > 0) return m[p.id];
        } catch {}
        return p.baseDefault || basePart(p).amt || 1000;
    };
    const rememberBase = (id, amt) => {
        try {
            const m = JSON.parse(localStorage.getItem(PREP_BASE_KEY)) || {};
            m[id] = amt;
            localStorage.setItem(PREP_BASE_KEY, JSON.stringify(m));
        } catch {}
    };

    // Everything the expanded row shows, derived from one number: how much base
    // you have. Locked parts do not scale.
    // base:water = X:1  ->  Bx = baseBrix * X/(X+1);  and back again.
    const ratioToBx = (X, bb) => bb * X / (X + 1);
    const bxToRatio = (bx, bb) => 1 / ((bb / bx) - 1);
    const r1 = (n) => Math.round(n * 10) / 10;
    // A nudge applies to the batch in front of you, not to the house spec — the
    // spec only moves when you say so.
    const prepOverride = new Map();   // id -> effective Bx for this batch
    const effBrix = (p) => prepOverride.has(p.id) ? prepOverride.get(p.id) : p.brix;

    function computePrep(p, baseAmt) {
        const bp = basePart(p);
        const rows = [];
        let total = 0;
        if (p.baseBrix && effBrix(p)) {
            const water = baseAmt * ((p.baseBrix / effBrix(p)) - 1);
            rows.push({ ing: bp.ing, txt: fmtG(baseAmt, bp.unit), base: true, key: 'base', raw: baseAmt, unit: bp.unit || 'g' });
            rows.push({ ing: 'Water to add', txt: fmtG(water, 'g'), key: 'water', raw: water, unit: 'g' });
            total = Math.round(baseAmt) + Math.round(water);
        } else {
            const factor = bp.amt > 0 ? (baseAmt / bp.amt) : 1;
            const units = new Set();
            (p.parts || []).forEach((part, i) => {
                const isBase = i === (p.baseIdx || 0);
                const amt = (part.locked || isBase) ? (isBase ? baseAmt : part.amt) : part.amt * factor;
                rows.push({ ing: part.ing, txt: fmtG(amt, part.unit), base: isBase, locked: !!part.locked,
                            idx: i, key: isBase ? 'base' : 'p' + i, raw: amt, unit: part.unit || 'g' });
                if (part.unit === 'g' || part.unit === 'ml') { units.add(part.unit); total += Math.round(amt); }
            });
            // A tincture is 500ml of vodka plus whole peppers — adding those
            // into one number would be a lie, so no yield line at all.
            if (units.size !== 1) total = null;
        }
        return { rows, total };
    }

    // ============ CLARIFICATION BENCH ============
    // A workbench, not a predictor. It will scale a build and tell you what goes
    // in the jar from day one, but it refuses to guess what comes back out — the
    // yield stays blank until a real make is measured and logged. Every number
    // here is either read from the spec or read off a jug.
    const CLARIFY_KEY = 'codex_clarify_v1';
    const CLARIFY_HOUSE = '__house';
    const CLARIFY_DEFAULT_MILK = 0.30;
    const CLARIFY_LOG_MAX = 20;
    const CL_BOTTLE = 700;

    const clarifyKey = (n) => String(n || '').toLowerCase().trim();
    const readClarifyAll = () => { try { return JSON.parse(localStorage.getItem(CLARIFY_KEY) || '{}') || {}; } catch { return {}; } };
    const splitFull = (full) => {
        const i = String(full || '').lastIndexOf(' — ');
        return i < 0 ? [full, ''] : [full.slice(0, i), full.slice(i + 3)];
    };
    function houseMilk() {
        const h = readClarifyAll()[CLARIFY_HOUSE] || {};
        return h.milkRatio > 0 ? h.milkRatio : CLARIFY_DEFAULT_MILK;
    }
    function setHouseMilk(r) {
        const all = readClarifyAll();
        all[CLARIFY_HOUSE] = Object.assign({}, all[CLARIFY_HOUSE] || {}, { milkRatio: r });
        try { localStorage.setItem(CLARIFY_KEY, JSON.stringify(all)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    function getClarify(name) {
        const d = readClarifyAll()[clarifyKey(name)] || {};
        return {
            name,
            mult:       d.mult > 0 ? d.mult : 1,
            input:      d.input > 0 ? d.input : 0,
            inputBase:  d.inputBase > 0 ? d.inputBase : 0,
            milkRatio:  d.milkRatio > 0 ? d.milkRatio : 0,
            pour:       d.pour > 0 ? d.pour : 0,
            brix:       d.brix > 0 ? d.brix : 0,
            notes:      d.notes || '',
            keeper:     d.keeper || null,
            onBench:    !!d.onBench,
            log:        Array.isArray(d.log) ? d.log : []
        };
    }
    function setClarify(name, patch) {
        const all = readClarifyAll();
        const k = clarifyKey(name);
        all[k] = Object.assign({}, all[k] || {}, patch);
        try { localStorage.setItem(CLARIFY_KEY, JSON.stringify(all)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }

    // The measured rows of a batch — what actually gets poured into the jar.
    const buildRows = (full) => (recipeVault[full] || [])
        .filter(r => !isDashCat(r.color) && !isToppedRow(r) && (r.amount || 0) > 0);
    const oneX = (full) => buildRows(full).reduce((a, r) => a + r.amount, 0);
    // What the recipe actually says, milk included — the lines you would change.
    const specRows = (full) => (recipeVault[full] || [])
        .filter(r => (!isDashCat(r.color) || isClarifyRow(r)) && !isToppedRow(r) && (r.amount || 0) > 0);

    // If the spec pours milk, that is the ratio. Otherwise the house figure.
    function specMilkRatio(full) {
        const milk = (recipeVault[full] || []).filter(isClarifyRow).reduce((a, r) => a + (r.amount || 0), 0);
        const base = oneX(full);
        return (milk > 0 && base > 0) ? milk / base : 0;
    }
    const milkRatioFor = (c, full) => c.milkRatio || specMilkRatio(full) || houseMilk();

    // How much of the finished base goes in one drink: the parent spec already
    // says, on the line where it calls for this batch.
    function pourFor(c, full) {
        if (c.pour > 0) return c.pour;
        const [drink] = splitFull(full);
        const row = (recipeVault[drink] || []).find(r => /clarif/i.test(r.name || '') && (r.amount || 0) > 0);
        return row ? row.amount : 0;
    }

    // Measured, never modelled. Null means nobody has logged a make yet.
    function yieldOf(c) {
        const runs = (c.log || []).filter(r => r.out > 0 && (r.in + (r.milk || 0)) > 0);
        if (!runs.length) return null;
        return {
            ratio: runs.reduce((a, r) => a + r.out / (r.in + (r.milk || 0)), 0) / runs.length,
            runs: runs.length
        };
    }
    const lastRun = (c) => (c.log || []).length ? c.log[c.log.length - 1] : null;
    // ts is the date written on the bottle and two batches can share one, so a
    // run carries its own id. Runs logged before that are keyed by their date.
    const runId = (r) => r.id || r.ts;
    const keeperRun = (c) => c.keeper ? (c.log || []).find(r => runId(r) === c.keeper) : null;

    // What the recipe looked like at the moment a make happened, so a later
    // difference can say "the honey changed" instead of just "it tastes off".
    function specSnapshot(full) {
        const rows = buildRows(full).map(r => [r.name, r.amount]);
        const preps = [];
        buildRows(full).forEach(r => {
            const p = Object.values(prepsData || {}).find(x => clarifyKey(x.name) === clarifyKey(r.name));
            if (p && p.brix > 0) preps.push([p.name, r1(p.brix)]);
        });
        return { rows, preps };
    }
    // Plain-language difference between two snapshots.
    function snapDiff(oldSnap, newSnap) {
        if (!oldSnap || !oldSnap.rows) return [];
        const out = [];
        const oldR = new Map(oldSnap.rows), newR = new Map(newSnap.rows);
        newR.forEach((amt, name) => {
            if (!oldR.has(name)) out.push(`${name} added (${amt} ml)`);
            else if (Math.abs(oldR.get(name) - amt) > 0.5) out.push(`${name} ${oldR.get(name)} → ${amt} ml`);
        });
        oldR.forEach((amt, name) => { if (!newR.has(name)) out.push(`${name} dropped`); });
        const oldP = new Map(oldSnap.preps || []), newP = new Map(newSnap.preps || []);
        newP.forEach((bx, name) => {
            if (oldP.has(name) && Math.abs(oldP.get(name) - bx) > 0.05) out.push(`${name} was ${oldP.get(name)} Bx, now ${bx}`);
        });
        return out;
    }

    // The bottle carries the date it was made, so that is what the log stores —
    // noon local, to keep it on the right day whatever the clock says.
    const dateInput = (ts) => {
        const d = new Date(ts);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const dateValue = (str, fallback) => {
        const m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return fallback;
        return new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0).getTime();
    };
    const shortDate = (ts) => new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

    const fmtMl = (n) => n >= 1000 ? (Math.round(n / 10) / 100) + ' L' : Math.round(n) + ' ml';
    function inBottles(ml) {
        const b = Math.floor(ml / CL_BOTTLE), rest = Math.round(ml - b * CL_BOTTLE);
        if (b < 1) return `${rest} ml`;
        return `${b} × ${CL_BOTTLE} ml` + (rest > 20 ? ` + ${rest}` : '');
    }
    const daysAgo = (ts) => {
        const d = Math.floor((Date.now() - ts) / 86400000);
        return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
    };

    // Anything that says clarified, anything specced with a milk pour, and
    // anything put here by hand.
    function clarifyBatches() {
        const out = [];
        Object.keys(recipeVault || {}).forEach(full => {
            const [, label] = splitFull(full);
            if (!label || !isBatchSection(label)) return;
            const auto = /clarif/i.test(label) || (recipeVault[full] || []).some(isClarifyRow);
            if (auto || getClarify(full).onBench) out.push(full);
        });
        return out.sort((a, b) => a.localeCompare(b));
    }

    const openClarify = new Set();
    let clarifyEdit = null;       // which number is open for typing
    let clarifyLogOpen = null;    // which batch is logging a make
    let clarifyHistOpen = null;   // which batch has its history unfolded
    let clarifyRunEdit = null;    // which logged run is open for correcting
    let clarifySpecEdit = null;   // which batch has its recipe open for changing
    const specPatch = new Map();  // ingredient name -> new amount, not yet saved

    function renderClarify() {
        const list = document.getElementById('clarify-list');
        if (!list) return;
        list.innerHTML = '';
        const names = clarifyBatches();
        if (!names.length) {
            list.innerHTML = '<div class="cl-none">Nothing on the bench yet. Clarify a drink below, or name a batch section "Clarified Batch" in CODEX.</div>';
        }
        names.forEach(full => {
            const c = getClarify(full);
            const y = yieldOf(c);
            const item = document.createElement('div');
            item.className = 'pz-item' + (openClarify.has(full) ? ' open' : '');
            const head = document.createElement('div');
            head.className = 'pz-head';
            const last = lastRun(c);
            head.innerHTML = `<span class="prep-name">${splitFull(full)[0]}</span>`
                + `<span class="prep-sub">${y ? Math.round(y.ratio * 100) + '%' : 'not measured'}`
                + `${last ? ' · ' + daysAgo(last.ts) : ''}</span>`;
            head.addEventListener('click', () => {
                triggerHaptic('light');
                const was = openClarify.has(full);
                openClarify.clear(); clarifyEdit = null; clarifyLogOpen = null;
                clarifyHistOpen = null; clarifyRunEdit = null;
                if (!was) openClarify.add(full);
                renderClarify();
            });
            item.appendChild(head);
            if (openClarify.has(full)) item.appendChild(buildClarifyBody(full, c, y));
            list.appendChild(item);
        });
        appendClarifyFoot(list);
    }

    function appendClarifyFoot(list) {
        const wrap = document.createElement('div');
        wrap.className = 'cl-foot';
        wrap.innerHTML = `<button class="cl-new">＋ CLARIFY A DRINK</button>`
            + `<button class="cl-house">HOUSE MILK · ${Math.round(houseMilk() * 100)}%</button>`;
        wrap.querySelector('.cl-new').addEventListener('click', () => {
            triggerHaptic('light');
            openClarifyTemplate();
        });
        wrap.querySelector('.cl-house').addEventListener('click', () => {
            triggerHaptic('light');
            openSelectModal('HOUSE MILK RATIO', [20, 25, 30, 35, 37.5, 40].map(p => ({
                label: p + '% of the build' + (Math.abs(houseMilk() * 100 - p) < 0.1 ? '   ✓' : ''), value: String(p)
            })), (v) => { setHouseMilk(parseFloat(v) / 100); renderClarify(); });
        });
        list.appendChild(wrap);
    }

    function buildClarifyBody(full, c, y) {
        const body = document.createElement('div');
        body.className = 'pz-body';
        const base1 = oneX(full);
        const mr = milkRatioFor(c, full);
        // A custom amount belongs to the recipe it was set against. Once the
        // recipe moves, scaling the new one down to an old total is nonsense —
        // so it lapses and the size chips take over again.
        // No stamp means it was saved before this rule existed, and there is no
        // way to tell which recipe it belonged to — so it lapses too.
        const stale = c.input > 0 && (!(c.inputBase > 0) || Math.abs(c.inputBase - base1) > 0.5);
        const custom = c.input > 0 && !stale;
        const input = custom ? c.input : base1 * c.mult;
        const milk = input * mr;
        const jar = input + milk;
        const out = y ? jar * y.ratio : 0;
        const pour = pourFor(c, full);
        const scale = base1 > 0 ? input / base1 : 1;

        const num = (k, label) => `<button class="pz-num" data-k="${k}">${label}</button>`;
        const edit = (k, label, val, unit) => (clarifyEdit === k)
            ? `<div class="pz-numedit"><span class="pz-numlbl">${label}</span>`
            + `<input type="number" inputmode="decimal" class="pz-numin" value="${val}">`
            + `<span class="pz-numunit">${unit}</span><button class="pz-numset">SET</button></div>` : '';
        const drinksAt = (ml) => (pour > 0 && ml > 0) ? Math.floor(ml / pour) : 0;

        // --- spec moved since the last make? say so before anything is poured ---
        const last = lastRun(c);
        const moved = last && last.spec ? snapDiff(last.spec, specSnapshot(full)) : [];

        let html = '';
        if (moved.length) {
            html += `<div class="cl-moved"><b>Spec changed since your last make</b>`
                  + moved.map(m => `<span>${m}</span>`).join('') + `</div>`;
        }
        // What you wrote down last time, before you make it again. The star
        // already means "this is the one to repeat", so its note is the note
        // for next time — it just needed to be somewhere you would read it
        // rather than folded away in a history row.
        const noted = (keeperRun(c) && keeperRun(c).note) ? keeperRun(c)
                    : [...(c.log || [])].reverse().find(r => r.note);
        if (noted && noted.note) {
            const star = keeperRun(c) && runId(keeperRun(c)) === runId(noted);
            html += `<div class="cl-lastnote">${star ? '\u2605 ' : ''}${noted.note}`
                  + `<i>${shortDate(noted.ts)}</i></div>`;
        }

        // --- how much are we making ---
        const editing = clarifySpecEdit === full;
        if (!editing) html += `<div class="pz-chips">` + [1, 2, 3].map(m => {
            const ml = base1 * m, o = y ? (ml * (1 + mr)) * y.ratio : 0;
            const d = drinksAt(o);
            return `<button class="pz-chip${(!custom && c.mult === m) ? ' on' : ''}" data-mult="${m}">`
                 + `${m}x${d ? `<i>${d} drinks</i>` : `<i>${fmtMl(ml)}</i>`}</button>`;
        }).join('') + `</div>`
              + (custom ? `<button class="cl-custom">custom \u00b7 ${fmtMl(input)} of build \u2014 tap a size to reset</button>` : '')
              + (stale ? `<div class="cl-lapsed">recipe changed, so the custom amount lapsed</div>` : '');

        // --- the build: scaled for making, or as written for changing ---
        if (editing) {
            html += `<div class="cl-sec">THE RECIPE · AS WRITTEN</div>`;
            specRows(full).forEach((r, i) => {
                const amt = specPatch.has(r.name) ? specPatch.get(r.name) : r.amount;
                const moved = specPatch.has(r.name) && specPatch.get(r.name) !== r.amount;
                html += `<div class="ir"><span>${r.name}${moved ? `<i class="cl-from">was ${Math.round(r.amount)}</i>` : ''}</span>`
                      + `<b>${num('s' + i, Math.round(amt) + ' ml')}</b></div>`
                      + edit('s' + i, r.name, Math.round(amt), 'ml');
            });
            html += `<div class="cl-editfoot">`
                  + `<button class="cl-speccancel">CANCEL</button>`
                  + `<button class="cl-specsave"${specPatch.size ? '' : ' disabled'}>SAVE TO CODEX</button></div>`;
        } else {
            html += `<div class="cl-sec">THE BUILD</div>`;
            buildRows(full).forEach((r, i) => {
                html += `<div class="ir"><span>${r.name}</span><b>${num('b' + i, Math.round(r.amount * scale) + ' ml')}</b></div>`
                      + edit('b' + i, r.name, Math.round(r.amount * scale), 'ml');
            });
            html += `<div class="ir"><span>Milk<span class="pz-dot"> · </span>${num('mr', Math.round(mr * 100) + '%')}</span><b>${num('milk', fmtMl(milk))}</b></div>`
                  + edit('milk', 'Milk', Math.round(milk), 'ml')
                  + edit('mr', 'Milk share', Math.round(mr * 100), '%')
                  + `<div class="ir tot"><span>INTO THE JAR</span><b>${num('input', fmtMl(jar))}</b></div>`
                  + edit('input', 'Into the jar', Math.round(jar), 'ml')
                  + `<button class="cl-specedit">EDIT THE RECIPE</button>`;
        }

        // --- what comes back, only once it has been measured ---
        //
        // Strength belongs here, beside the volume, not stranded under the
        // history. And once a make is logged it is worked out from that make's
        // own milk: the planned ratio describes the recipe, the run describes
        // the bottle in the fridge, and only one of those is what you pour.
        // Shared by the history and the prompt below it, which are siblings.
        // The Brix comparison belongs on the make it describes, not in a block
        // of its own below the table.
        const prevBrix = [...(c.log || [])].reverse().find(r => r.brix > 0 && runId(r) !== runId(lastRun(c) || {}));
        const shownBrix = c.brix || (lastRun(c) || {}).brix || 0;
        const brixNudge = (r) => {
            if (!prevBrix || !(prevBrix.brix > 0) || !(r.brix > 0)) return '';
            if (runId(r) !== runId(lastRun(c) || {})) return '';
            const d = r.brix - prevBrix.brix;
            if (Math.abs(d) < 1) return `<div class="cl-runbrix">same as ${shortDate(prevBrix.ts)}</div>`;
            const back = d > 0 ? `${Math.round(out * (r.brix / prevBrix.brix - 1))} ml water brings it back`
                               : `${Math.round(out * (prevBrix.brix - r.brix) / 100)} g sugar brings it back`;
            return `<div class="cl-runbrix">${r1(Math.abs(d))} ${d > 0 ? 'above' : 'below'} ${shortDate(prevBrix.ts)} \u2014 ${back}</div>`;
        };
        const specAbvPct = sectionAbv(full);
        const keeper = keeperRun(c) || lastRun(c);
        const runMilk = keeper && keeper.in > 0 ? (keeper.milk || 0) : null;
        const fromRun = runMilk != null;
        const finalAbv = fromRun
            ? specAbvPct.pct * keeper.in / (keeper.in + runMilk)
            : (jar > 0 ? specAbvPct.pct * input / jar : 0);

        if (!editing) {
        html += `<div class="cl-sec">WHAT YOU GET BACK</div>`;
        if (specAbvPct.pct > 0) {
            html += `<div class="ir"><span>ABV${fromRun ? `<i class="cl-when">as made ${shortDate(keeper.ts)}</i>` : ''}</span>`
                  + `<b class="cl-was">${r1(specAbvPct.pct)}%</b><b>\u2192 ${r1(finalAbv)}%</b></div>`;
            if (specAbvPct.missing.length) {
                html += `<button class="cl-warn">${specAbvPct.missing.length === 1 ? 'This is' : 'These are'} on the category default, not the bottle \u2014 ${specAbvPct.missing.join(', ')}. Tap to set.</button>`;
            }
            // Why the strength is what it is, and why losing liquid to the
            // curds does not change it — the thing that is least obvious here.
            if (clarifyMathsFor !== full) {
                html += `<button class="maths-toggle cl-maths" data-c="${full}">SHOW THE MATHS</button>`;
            } else {
                const inml = fromRun ? keeper.in : input;
                const mlk = fromRun ? runMilk : milk;
                const jarml = inml + mlk;
                const eth = inml * specAbvPct.pct / 100;
                const row = (l, r) => `<div class="mq-row"><span>${l}</span><b>${r}</b></div>`;
                html += `<div class="maths">`
                      + `<div class="mq-head">INTO THE JAR${fromRun ? ' \u00b7 AS MADE' : ''}</div>`
                      + row('the build', `${r1(inml)} ml at ${r1(specAbvPct.pct)}%`)
                      + row('alcohol in it', `${r1(inml)} \u00d7 ${r1(specAbvPct.pct)}% = ${eth.toFixed(0)} ml`)
                      + row('milk', `${r1(mlk)} ml`)
                      + row('<b>jar</b>', `${r1(jarml)} ml`)
                      + `<div class="mq-head">STRENGTH</div>`
                      + row(`${eth.toFixed(0)} \u00f7 ${r1(jarml)}`, `${r1(finalAbv)}%`);
                const outml = fromRun ? keeper.out : 0;
                if (outml > 0) {
                    html += `<div class="mq-head">WHY THE YIELD DOES NOT CHANGE IT</div>`
                          + row('you got back', `${r1(outml)} ml`)
                          + row('alcohol recovered', `${eth.toFixed(0)} \u00d7 ${r1(outml)}\u00f7${r1(jarml)} = ${(eth * outml / jarml).toFixed(0)} ml`)
                          + row('<b>still</b>', `${r1(eth * outml / jarml / outml * 100)}%`)
                          + `<div class="mq-note">The liquid held in the curds is the same strength as the liquid that runs through, so throwing it away takes alcohol and volume in the same proportion.</div>`;
                }
                if (c.pour > 0) {
                    const beer = 500 * 4.7 / 100;
                    html += `<div class="mq-head">A ${r1(c.pour)} ML POUR</div>`
                          + row('alcohol', `${(c.pour * finalAbv / 100).toFixed(1)} ml`)
                          + row('a 0.5 L at 4.7%', `${beer.toFixed(1)} ml`)
                          + row('<b>that is</b>', `${(c.pour * finalAbv / 100 / beer).toFixed(1)} \u00d7 a halvliter`);
                }
                html += `<button class="maths-toggle open cl-maths" data-c="${full}">HIDE THE MATHS</button></div>`;
            }
        }
        if (y) {
            const recent = (c.log || []).filter(r => r.out > 0 && (r.in + (r.milk || 0)) > 0)
                .slice(-4).map(r => Math.round(r.out / (r.in + (r.milk || 0)) * 100));
            html += `<div class="ir tot"><span>${Math.round(y.ratio * 100)}% OVER ${y.runs} MAKE${y.runs === 1 ? '' : 'S'}`
                  + (recent.length > 1 ? `<i class="cl-trend">${recent.join(' \u00b7 ')}</i>` : '')
                  + `</span>`
                  + `<b>${num('out', fmtMl(out))}</b></div>`
                  + edit('out', 'You get back', Math.round(out), 'ml')
                  + `<div class="cl-bottles">${inBottles(out)}${pour > 0 ? ` · ${drinksAt(out)} drinks at ${pour} ml` : ''}</div>`;
            if (pour > 0) {
                html += `<div class="ir"><span>I need this many drinks</span><b>${num('need', drinksAt(out) + '')}</b></div>`
                      + edit('need', 'Drinks needed', drinksAt(out), 'drinks');
            }
        } else {
            html += `<div class="cl-unknown">Not measured yet. Make it, pour it out, measure it — then this knows.</div>`;
        }

        html += `<button class="cl-log">${clarifyLogOpen === full ? 'CANCEL' : 'LOG WHAT YOU GOT'}</button>`;
        /* log + history live inside the "not editing" branch above */
        if (clarifyLogOpen === full) {
            html += `<div class="cl-logform">`
                  + `<label class="date">Made<input type="date" class="cl-ldate" value="${dateInput(Date.now())}"></label>`
                  + `<label>In<input type="number" inputmode="decimal" class="cl-in" value="${Math.round(input)}"></label>`
                  + `<label>Milk<input type="number" inputmode="decimal" class="cl-milk" value="${Math.round(milk)}"></label>`
                  + `<label>Out<input type="number" inputmode="decimal" class="cl-out" value=""></label>`
                  + `</div>`
                  + `<div class="cl-logform2">`
                  + `<label>Brix<input type="number" inputmode="decimal" class="cl-lbrix" value="${c.brix || ''}"></label>`
                  + `<label>Citric g<input type="number" inputmode="decimal" class="cl-lacid" value=""></label>`
                  + `<label class="wide">Note<input type="text" class="cl-lnote" placeholder="anything odd"></label>`
                  + `<button class="cl-save">SAVE</button></div>`
                  + `<div class="cl-bottlehint"></div>`;
        }

        // --- history ---
        const runs = (c.log || []).filter(r => r.out > 0);
        if (runs.length) {
            const ref = keeperRun(c) || runs[runs.length - 1];
            html += `<button class="cl-hist">${clarifyHistOpen === full ? 'HIDE' : `${runs.length} MAKE${runs.length === 1 ? '' : 'S'} LOGGED`}</button>`;
            if (clarifyHistOpen === full) {
                // Columns, so the eye can run down a figure instead of hunting
                // for it in a stack of cards.
                html += `<div class="cl-runs"><div class="cl-runhead">`
                     + `<span>DATE</span><span>OUT</span><span>YIELD</span><span>BRIX</span><span></span></div>`
                     + [...runs].reverse().map(r => {
                    const pc = Math.round(r.out / (r.in + (r.milk || 0)) * 100);
                    const isK = c.keeper === runId(r);
                    const diff = (r !== ref && ref.spec) ? snapDiff(ref.spec, r.spec || {}) : [];
                    const under = [];
                    if (r.acid > 0) under.push(`${r1(r.acid)} g citric`);
                    if (r.note) under.push(r.note);
                    if (clarifyRunEdit === runId(r)) {
                        // Correcting a run you already logged: same fields, plus
                        // a way to throw out one entered by mistake.
                        return `<div class="cl-run editing">`
                             + `<div class="cl-logform">`
                             + `<label class="date">Made<input type="date" class="cl-edate" value="${dateInput(r.ts)}"></label>`
                             + `<label>In<input type="number" inputmode="decimal" class="cl-ein" value="${Math.round(r.in || 0)}"></label>`
                             + `<label>Milk<input type="number" inputmode="decimal" class="cl-emilk" value="${Math.round(r.milk || 0)}"></label>`
                             + `<label>Out<input type="number" inputmode="decimal" class="cl-eout" value="${Math.round(r.out || 0)}"></label>`
                             + `</div><div class="cl-logform2">`
                             + `<label>Brix<input type="number" inputmode="decimal" class="cl-ebrix" value="${r.brix || ''}"></label>`
                             + `<label>Citric g<input type="number" inputmode="decimal" class="cl-eacid" value="${r.acid || ''}"></label>`
                             + `<label class="wide">Note<input type="text" class="cl-enote" value="${(r.note || '').replace(/"/g, '&quot;')}"></label>`
                             + `</div><div class="cl-editfoot">`
                             + `<button class="cl-rundel" data-id="${runId(r)}">DELETE</button>`
                             + `<button class="cl-runcancel">CANCEL</button>`
                             + `<button class="cl-runsave" data-id="${runId(r)}">SAVE</button></div></div>`;
                    }
                    return `<div class="cl-run${isK ? ' keep' : ''}" data-id="${runId(r)}">`
                         + `<div class="cl-runtop">`
                         + `<span>${shortDate(r.ts)}</span>`
                         + `<span>${fmtMl(r.out)}</span><span>${pc}%</span><span>${r.brix ? r1(r.brix) : '\u2014'}</span>`
                         + `<button class="cl-star" data-id="${runId(r)}">${isK ? '\u2605' : '\u2606'}</button></div>`
                         + (under.length ? `<div class="cl-runnote">${under.join(' \u00b7 ')}</div>` : '')
                         + (diff.length ? `<div class="cl-rundiff">${diff.join(' \u00b7 ')}</div>` : '')
                         + brixNudge(r)
                         + `</div>`;
                }).join('') + `</div>`;
            }
        }

        }
        // --- brix ---
        // The reading itself is a column in the history and the comparison now
        // sits on the make it describes, so all that is left here is the way to
        // record one when there is nothing measured yet.
        if (!editing) {
        if (!shownBrix) {
            html += `<div class="cl-sec">BRIX</div>`
                  + `<div class="ir"><span>this batch</span><b>${num('brix', 'measure')}</b></div>`
                  + edit('brix', 'Brix this batch', '', 'Bx');
        }
        html += `<div class="cl-noteswrap"><textarea class="cl-notes" placeholder="How you make it, what to watch for\u2026">${c.notes || ''}</textarea></div>`;
        }

        body.innerHTML = html;
        bindClarifyBody(body, full, c, y, { base1, mr, input, milk, jar, out, pour, scale });
        return body;
    }

    function bindClarifyBody(body, full, c, y, v) {
        body.querySelector('.cl-custom')?.addEventListener('click', () => {
            triggerHaptic('light');
            setClarify(full, { input: 0, inputBase: 0 });
            renderClarify();
        });
        body.querySelectorAll('.pz-chip[data-mult]').forEach(ch => ch.addEventListener('click', () => {
            triggerHaptic('light');
            clarifyEdit = null;
            setClarify(full, { mult: parseFloat(ch.getAttribute('data-mult')), input: 0, inputBase: 0 });
            renderClarify();
        }));
        body.querySelectorAll('.pz-num').forEach(b => b.addEventListener('click', () => {
            triggerHaptic('light');
            const k = b.getAttribute('data-k');
            clarifyEdit = (clarifyEdit === k) ? null : k;
            renderClarify();
        }));

        const commit = () => {
            const inp = body.querySelector('.pz-numin');
            if (!inp) return;
            const k = clarifyEdit, val = parseFloat(inp.value);
            const bad = () => inp.classList.add('bad');
            if (!(val > 0) && k !== 'brix') return bad();
            let patch = null;
            if (k === 'mr') patch = val < 100 ? { milkRatio: val / 100 } : null;
            else if (k === 'milk') patch = v.input > 0 ? { milkRatio: val / v.input } : null;
            else if (k === 'input') patch = { inputBase: v.base1, input: val / (1 + v.mr) };
            else if (k === 'out') patch = y ? { inputBase: v.base1, input: val / y.ratio / (1 + v.mr) } : null;
            else if (k === 'need') patch = (y && v.pour > 0) ? { inputBase: v.base1, input: (val * v.pour) / y.ratio / (1 + v.mr) } : null;
            else if (k === 'brix') patch = { brix: val > 0 ? val : 0 };
            else if (/^s\d+$/.test(k)) {
                // Changing the recipe itself, not this batch.
                const row = specRows(full)[+k.slice(1)];
                if (!row) return bad();
                specPatch.set(row.name, val);
                clarifyEdit = null;
                return renderClarify();
            }
            else if (/^b\d+$/.test(k)) {
                // Scale the whole build to whatever you actually have of this one.
                const row = buildRows(full)[+k.slice(1)];
                patch = (row && row.amount > 0) ? { inputBase: v.base1, input: v.base1 * (val / row.amount) } : null;
            }
            if (!patch) return bad();
            triggerHaptic('light');
            setClarify(full, patch);
            clarifyEdit = null;
            renderClarify();
        };
        body.querySelector('.pz-numset')?.addEventListener('click', commit);
        const ni = body.querySelector('.pz-numin');
        if (ni) {
            ni.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
            ni.addEventListener('input', () => ni.classList.remove('bad'));
            ni.focus(); try { ni.select(); } catch {}
        }

        body.querySelector('.cl-specedit')?.addEventListener('click', () => {
            triggerHaptic('light');
            clarifySpecEdit = full; specPatch.clear(); clarifyEdit = null;
            renderClarify();
        });
        body.querySelector('.cl-speccancel')?.addEventListener('click', () => {
            triggerHaptic('light');
            clarifySpecEdit = null; specPatch.clear(); clarifyEdit = null;
            renderClarify();
        });
        body.querySelector('.cl-specsave')?.addEventListener('click', () => {
            if (!specPatch.size) return;
            triggerHaptic('heavy');
            saveBenchSpec(full);
        });

        body.querySelector('.cl-log')?.addEventListener('click', () => {
            triggerHaptic('light');
            clarifyLogOpen = clarifyLogOpen === full ? null : full;
            clarifyEdit = null; renderClarify();
        });
        const outIn = body.querySelector('.cl-out');
        if (outIn) {
            const hint = body.querySelector('.cl-bottlehint');
            // Show the bottle count while typing, so it can be checked against
            // what is actually standing on the pass.
            const upd = () => {
                const n = parseFloat(outIn.value) || 0;
                hint.innerText = n > 0 ? `that's ${inBottles(n)}` : '';
            };
            outIn.addEventListener('input', () => { outIn.classList.remove('bad'); upd(); });
            outIn.focus();
        }
        body.querySelector('.cl-save')?.addEventListener('click', () => {
            const g = (sel) => parseFloat((body.querySelector(sel) || {}).value) || 0;
            const run = {
                id: Date.now(),
                ts: dateValue((body.querySelector('.cl-ldate') || {}).value, Date.now()),
                in: g('.cl-in'), milk: g('.cl-milk'), out: g('.cl-out'),
                brix: g('.cl-lbrix'), acid: g('.cl-lacid'),
                note: (body.querySelector('.cl-lnote') || {}).value || '',
                spec: specSnapshot(full)
            };
            if (!(run.in > 0) || !(run.out > 0)) { body.querySelector('.cl-out')?.classList.add('bad'); return; }
            triggerHaptic('heavy');
            const log = [...(c.log || []), run].sort((a, b) => a.ts - b.ts).slice(-CLARIFY_LOG_MAX);
            const patch = { log, input: run.in, inputBase: oneX(full) };
            if (run.brix > 0) patch.brix = run.brix;
            setClarify(full, patch);
            setBatchYield(full, Math.round(run.out));
            clarifyLogOpen = null;
            renderClarify();
            showToast(`Logged — ${Math.round(run.out / (run.in + run.milk) * 100)}% yield`);
        });

        body.querySelector('.cl-maths')?.addEventListener('click', (e) => {
            e.stopPropagation();
            triggerHaptic('light');
            const k = e.currentTarget.getAttribute('data-c');
            clarifyMathsFor = (clarifyMathsFor === k) ? null : k;
            renderClarify();
        });
        body.querySelector('.cl-hist')?.addEventListener('click', () => {
            triggerHaptic('light');
            clarifyHistOpen = clarifyHistOpen === full ? null : full;
            clarifyRunEdit = null;
            renderClarify();
        });
        body.querySelectorAll('.cl-run[data-id]').forEach(row => row.addEventListener('click', (e) => {
            if (e.target.closest('.cl-star')) return;
            triggerHaptic('light');
            const id = parseFloat(row.getAttribute('data-id'));
            clarifyRunEdit = clarifyRunEdit === id ? null : id;
            renderClarify();
        }));
        body.querySelector('.cl-runcancel')?.addEventListener('click', () => {
            triggerHaptic('light'); clarifyRunEdit = null; renderClarify();
        });
        body.querySelector('.cl-runsave')?.addEventListener('click', (e) => {
            const id = parseFloat(e.target.getAttribute('data-id'));
            const g = (sel) => parseFloat((body.querySelector(sel) || {}).value) || 0;
            const out = g('.cl-eout'), inn = g('.cl-ein');
            if (!(inn > 0) || !(out > 0)) { body.querySelector('.cl-eout')?.classList.add('bad'); return; }
            triggerHaptic('heavy');
            const log = (c.log || []).map(r => runId(r) !== id ? r : Object.assign({}, r, {
                id, ts: dateValue((body.querySelector('.cl-edate') || {}).value, r.ts),
                in: inn, milk: g('.cl-emilk'), out,
                brix: g('.cl-ebrix'), acid: g('.cl-eacid'),
                note: (body.querySelector('.cl-enote') || {}).value || ''
            })).sort((a, b) => a.ts - b.ts);
            setClarify(full, { log });
            clarifyRunEdit = null;
            renderClarify();
            showToast('Run updated');
        });
        body.querySelector('.cl-rundel')?.addEventListener('click', (e) => {
            const id = parseFloat(e.target.getAttribute('data-id'));
            triggerHaptic('heavy');
            const log = (c.log || []).filter(r => runId(r) !== id);
            const patch = { log };
            if (c.keeper === id) patch.keeper = null;
            setClarify(full, patch);
            clarifyRunEdit = null;
            renderClarify();
            showToast('Run deleted');
        });
        body.querySelectorAll('.cl-star').forEach(st => st.addEventListener('click', (e) => {
            e.stopPropagation();
            triggerHaptic('medium');
            const id = parseFloat(st.getAttribute('data-id'));
            setClarify(full, { keeper: c.keeper === id ? null : id });
            renderClarify();
        }));
        body.querySelector('.cl-warn')?.addEventListener('click', () => {
            triggerHaptic('light');
            const miss = sectionAbv(full).missing;
            if (miss.length === 1) { openIngredientStrength(miss[0], renderClarify); return; }
            openSelectModal('SET AN ABV', miss.map(n => ({ label: n, value: n })), (name) => {
                openAfterCurrentSheet(() => openIngredientStrength(name, renderClarify));
            });
        });
        const nt = body.querySelector('.cl-notes');
        nt?.addEventListener('blur', () => setClarify(full, { notes: nt.value }));
    }

    // Edits made at the bench go through the builder's own state and the one
    // save path, so a recipe changed here is a recipe changed everywhere.
    async function saveBenchSpec(full) {
        const [drink, label] = splitFull(full);
        if (typeof window.editSpec !== 'function') return;
        window.editSpec(drink);
        const sec = (builderState.sections || []).find(x => clarifyKey(x.name) === clarifyKey(label));
        if (!sec) { showToast('Could not find that section to save'); return; }
        sec.ingredients.forEach(ing => {
            if (specPatch.has(ing.name)) ing.amount = specPatch.get(ing.name);
        });
        specPatch.clear();
        clarifySpecEdit = null;
        renderClarify();              // leave edit mode now, not when the sheet replies
        await saveSpecFromBuilder();
    }

    // Strength of the liquid going in, and an honest list of what it could not
    // find — a missing bottle silently counts as 0% otherwise.
    function sectionAbv(full) {
        let vol = 0, alc = 0;
        const subOf = {};
        const missing = [];
        buildRows(full).forEach(r => {
            const sh = shelfData && shelfData[r.name];
            let abv = (sh && typeof sh.abv === 'number') ? sh.abv : null;
            // Juice and syrup are 0% whether or not anyone wrote it down. A
            // spirit or liqueur reading zero is almost always a blank field,
            // not a zero-proof bottle, and it drags the whole batch down.
            const unchecked = sh && sh.abvAuto;
            if (BOTTLED_CATS.includes(r.color) && (!(abv > 0) || unchecked)) {
                missing.push(r.name);
            }
            if (abv == null) abv = shelfDefaultAbvs[r.color] || 0;
            vol += r.amount; alc += r.amount * abv;
        });
        return { pct: vol > 0 ? alc / vol : 0, missing };
    }

    // Start a clarification from a drink you already have: its spec, scaled to
    // the serves you want, with milk on top. Lands in the builder for a look
    // before it is saved, rather than writing to the sheet behind your back.
    function openClarifyTemplate() {
        const drinks = Object.keys(recipeVault || {})
            .filter(n => !n.includes(' — ') && !isStandaloneName(n))
            .filter(n => !Object.keys(recipeVault).some(k => k === `${n} — Clarified Batch`))
            .sort();
        if (!drinks.length) { showToast('No drinks to clarify'); return; }
        openSelectModal('CLARIFY WHICH DRINK', drinks.map(n => ({ label: n, value: n })), (drink) => {
            openSelectModal('HOW MANY SERVES', [10, 15, 20, 25, 30].map(n => ({ label: n + ' drinks', value: String(n) })),
                (serves) => buildClarifiedSection(drink, parseInt(serves, 10)));
        });
    }

    function buildClarifiedSection(drink, serves) {
        const rows = (recipeVault[drink] || []).filter(r => !isDashCat(r.color) && !isToppedRow(r) && (r.amount || 0) > 0);
        if (!rows.length) { showToast('That spec has nothing to scale'); return; }
        if (typeof window.editSpec !== 'function') return;
        document.querySelector('.nav-tab[data-target="codex-module"]')?.click();
        window.editSpec(drink);
        const mr = houseMilk();
        const base = rows.reduce((a, r) => a + r.amount * serves, 0);
        const sec = {
            name: 'Clarified Batch',
            ingredients: rows.map(r => ({ amount: Math.round(r.amount * serves), name: r.name, cat: r.color, unit: r.unit }))
        };
        sec.ingredients.push({ amount: Math.round(base * mr), name: 'Whole milk', cat: 'static-ruby', unit: 'clarify' });
        builderState.sections = builderState.sections.filter(x => !/clarified/i.test(x.name));
        builderState.sections.push(sec);
        renderBuilder();
        showToast(`${serves} serves · ${fmtMl(base)} + ${fmtMl(base * mr)} milk — check it and save`);
    }

    function renderPreps() {
        const list = document.getElementById('preps-list');
        if (!list) return;
        list.innerHTML = '';
        if (editingPrep) { renderPrepForm(list, editingPrep); return; }

        prepList().forEach(p => {
            const bp = basePart(p);
            const badge = `${fmtAmt(p.baseDefault || bp.amt, bp.unit)} ${String(bp.ing || '').toLowerCase()}`.trim();
            const wrap = document.createElement('div');
            wrap.className = 'pz-item' + (openPreps.has(p.id) ? ' open' : '');
            const head = document.createElement('div');
            head.className = 'pz-head';
            head.innerHTML = `<span class="prep-name">${p.name}</span><span class="prep-sub">${badge}</span>`;
            head.addEventListener('click', () => {
                triggerHaptic('light');
                // Accordion: one prep open at a time, so the card you are reading
                // is the only thing on screen.
                const wasOpen = openPreps.has(p.id);
                openPreps.clear();
                if (!wasOpen) openPreps.add(p.id);
                renderPreps();
    renderClarify();
            });
            wrap.appendChild(head);
            if (openPreps.has(p.id)) wrap.appendChild(buildPrepBody(p));
            list.appendChild(wrap);
        });

        const add = document.createElement('button');
        add.className = 'pz-add';
        add.textContent = '＋ NEW PREPARATION';
        add.addEventListener('click', () => {
            triggerHaptic('light');
            editingPrep = { id: 'p_' + Date.now().toString(36), name: '', order: prepList().length + 1,
                            baseIdx: 0, parts: [{ amt: 1000, unit: 'g', ing: '' }], method: '' };
            renderPreps();
        });
        list.appendChild(add);
    }

    // The spec only moves when you say so: tonight's jug can drift from the house
    // number all it likes, and this is the one place that writes it back.
    function saveSpecHtml(p) {
        if (!p.baseBrix || !effBrix(p)) return '';
        return Math.abs(effBrix(p) - p.brix) > 0.05
            ? `<button class="pz-savespec">SAVE AS NEW DEFAULT \u00b7 spec is ${r1(p.brix)} Bx</button>` : '';
    }

    function bindSaveSpec(body, p) {
        const save = body.querySelector('.pz-savespec');
        if (!save) return;
        save.addEventListener('click', () => {
            triggerHaptic('heavy');
            p.brix = r1(effBrix(p));
            prepOverride.delete(p.id);
            prepsData[p.id] = p;
            savePreps();
            renderPreps();
            showToast(`${p.name} spec is now ${r1(p.brix)} Bx`);
        });
    }

    // Type the number you actually want; the rest re-solves around it. Each number
    // holds something different steady — change the base and the strength holds,
    // change the water and the strength moves, ask for a yield and the base moves
    // to meet it. Returns what to change, or null if the number makes no sense.
    function solvePrep(p, key, v, baseAmt) {
        if (!(v > 0)) return null;
        const bp = basePart(p), bb = p.baseBrix, bx = effBrix(p);
        if (bb && bx) {
            if (key === 'base')  return { baseAmt: v };
            if (key === 'water') return { brix: bb * baseAmt / (baseAmt + v) };
            if (key === 'total') return v > baseAmt * 0 ? { baseAmt: v * bx / bb } : null;
            if (key === 'bx')    return v < bb ? { brix: v } : null;
            if (key === 'ratio') return { brix: ratioToBx(v, bb) };
            return null;
        }
        if (key === 'base') return { baseAmt: v };
        if (/^p\d+$/.test(key)) {
            const i = +key.slice(1);
            const part = (p.parts || [])[i];
            if (!part) return null;
            // Locked means "hold this one". Typing into it changes the recipe,
            // not the size of the make — that is the ratio dial.
            if (part.locked) return { partAmt: { i, v } };
            if (!(part.amt > 0) || !(bp.amt > 0)) return null;
            return { baseAmt: bp.amt * (v / part.amt) };
        }
        if (key === 'serve') return { serveMl: Math.round(v) };
        if (key === 'total') {
            // total = baseAmt * (1 + unlocked/bp.amt) + locked — linear, so solvable.
            let U = 0, L = 0;
            (p.parts || []).forEach((part, i) => {
                if (i === (p.baseIdx || 0)) return;
                if (part.unit !== 'g' && part.unit !== 'ml') return;
                if (part.locked) L += part.amt; else U += part.amt;
            });
            const b = (v - L) / (1 + (bp.amt > 0 ? U / bp.amt : 0));
            return b > 0 ? { baseAmt: b } : null;
        }
        return null;
    }

    function buildPrepBody(p) {
        const body = document.createElement('div');
        body.className = 'pz-body';
        let baseAmt = baseAmountFor(p);
        const bp = basePart(p);
        const def = p.baseDefault || bp.amt || 1000;
        let numEdit = null;              // which number is open for typing

        const draw = () => {
            const { rows, total } = computePrep(p, baseAmt);
            const chips = [def / 2, def, def * 2];
            const tu = bp.unit === 'ml' ? 'ml' : 'g';
            // The ratio is not a separate readout any more — it rides on the water
            // line, which is the only line it describes.
            const bxNow = effBrix(p);
            const ratioN = (p.baseBrix && bxNow) ? r1(bxToRatio(bxNow, p.baseBrix)) : null;
            // Any number that can be solved for is a button, marked with a dotted
            // underline. Tapping one opens a single editor under that row.
            const numCell = (key, label) => key
                ? `<button class="pz-num" data-k="${key}">${label}</button>` : label;
            // A measured pour divides into the batch. A float poured till it
            // covers does not, so that one waits for a real make.
            const serveLine = (total, tu) => {
                if (p.serveMl > 0) {
                    const n = Math.floor(total / p.serveMl);
                    return `<div class="pz-serves">${n} SERVES AT `
                         + `<button class="pz-num" data-k="serve">${fmtG(p.serveMl, tu)}</button></div>`
                         + editRow('serve', 'Serve size', Math.round(p.serveMl), tu);
                }
                const note = prepRunNote(p.id);
                if (note) return `<div class="pz-serves">${note}</div>`;
                return `<button class="pz-serveset">SET A SERVE SIZE</button>`;
            };
            const editRow = (key, label, val, unit) => (numEdit === key)
                ? `<div class="pz-numedit"><span class="pz-numlbl">${label}</span>`
                + `<input type="number" inputmode="decimal" class="pz-numin" value="${val}">`
                + `<span class="pz-numunit">${unit}</span>`
                + `<button class="pz-numset">SET</button></div>` : '';
            body.innerHTML = `
                <div class="pz-chips">
                    ${chips.map(c => `<button class="pz-chip${Math.abs(c - baseAmt) < 0.01 ? ' on' : ''}" data-amt="${c}">${fmtAmt(c, bp.unit)}</button>`).join('')}
                    <button class="pz-chip pz-other${chips.some(c => Math.abs(c - baseAmt) < 0.01) ? '' : ' on'}">OTHER</button>
                </div>
                <div class="pz-otherrow${chips.some(c => Math.abs(c - baseAmt) < 0.01) ? ' hidden' : ''}">
                    <input type="number" inputmode="decimal" class="pz-otherin" placeholder="${bp.unit || 'g'}" value="${chips.some(c => Math.abs(c - baseAmt) < 0.01) ? '' : Math.round(baseAmt)}">
                    <button class="pz-otherset">SET</button>
                </div>
                ${ratioN != null ? `<div class="pz-setter">`
                    + `<div class="pz-set"><span class="pz-setlbl">BRIX</span>${numCell('bx', r1(bxNow) + ' Bx')}</div>`
                    + `<div class="pz-setsep"></div>`
                    + `<div class="pz-set"><span class="pz-setlbl">RATIO</span>${numCell('ratio', ratioN + ' : 1')}</div>`
                    + `</div>`
                    + editRow('bx', 'Brix', r1(bxNow), 'Bx')
                    + editRow('ratio', 'Ratio', ratioN, ': 1') : ''}
                <div class="pz-baseline">YOU HAVE ${fmtAmt(baseAmt, bp.unit)} ${String(bp.ing || '').toUpperCase()}</div>
                ${rows.map(r => `<div class="ir${r.base ? ' pz-is-base' : ''}"><span>${r.ing}`
                    + (r.base || r.idx == null ? '' : `<button class="pz-hold${r.locked ? ' on' : ''}" data-i="${r.idx}" aria-label="Hold ${r.ing} while the rest scale">HOLD</button>`)
                    + `</span><b>${numCell(r.key, r.txt)}</b></div>`
                    + editRow(r.key, r.ing, Math.round(r.raw), r.unit)).join('')}
                ${total != null ? `<div class="ir tot"><span>MAKES</span><b>${numCell('total', fmtG(total, tu))}</b></div>`
                    + editRow('total', 'Makes', Math.round(total), tu) + serveLine(total, tu) : ''}
                ${saveSpecHtml(p)}
                ${p.method ? `<div class="prep-method">${p.method}</div>` : ''}
                ${p.brix ? `<button class="pz-fixbtn">MEASURE &amp; FIX</button><div class="pz-fix hidden">
                    <div class="pz-fixrow"><span>Batch weight</span><input type="number" inputmode="decimal" class="pz-fixwt" placeholder="g" value="${total != null ? Math.round(total) : ''}"></div>
                    <div class="pz-fixrow"><span>Refractometer reading</span><input type="number" inputmode="decimal" class="pz-fixin" placeholder="Bx"><button class="pz-fixgo">GO</button></div>
                    <div class="pz-fixout"></div></div>` : ''}
                <div class="pz-acts"><button class="pz-act pz-log">LOG MAKE</button><button class="pz-act pz-edit">EDIT</button><button class="pz-act pz-del">DELETE</button></div>`;

            bindSaveSpec(body, p);

            // HOLD keeps an ingredient where it is while the chips scale the
            // rest, so you can dial one side of a two-part batch on its own.
            body.querySelectorAll('.pz-hold').forEach(b => b.addEventListener('click', () => {
                triggerHaptic('light');
                const i = +b.getAttribute('data-i');
                const part = (p.parts || [])[i];
                if (!part) return;
                if (part.locked) delete part.locked; else part.locked = true;
                savePreps();
                numEdit = null;
                draw();
            }));

            body.querySelector('.pz-serveset')?.addEventListener('click', () => {
                triggerHaptic('light');
                numEdit = 'serve';
                p.serveMl = p.serveMl || Math.round(total / 10) || 100;
                draw();
            });

            body.querySelector('.pz-log')?.addEventListener('click', () => {
                triggerHaptic('light');
                const made = total, unit = (basePart(p).unit === 'ml') ? 'ml' : 'g';
                openNumberModal(`${String(p.name).toUpperCase()}`, 0, 'drinks covered', (n) => {
                    logPrepRun(p.id, made || 0, unit, Math.round(n));
                    showToast(`Logged \u2014 covered ${Math.round(n)}`);
                    draw();
                }, { min: 0 });
            });

            body.querySelectorAll('.pz-num').forEach(b => b.addEventListener('click', () => {
                triggerHaptic('light');
                const k = b.getAttribute('data-k');
                numEdit = (numEdit === k) ? null : k;
                draw();
            }));
            const commitNum = () => {
                const inp = body.querySelector('.pz-numin');
                if (!inp) return;
                const out = solvePrep(p, numEdit, parseFloat(inp.value), baseAmt);
                if (!out) { inp.classList.add('bad'); return; }
                triggerHaptic('light');
                if (out.baseAmt != null) { baseAmt = out.baseAmt; rememberBase(p.id, baseAmt); }
                if (out.brix != null) prepOverride.set(p.id, out.brix);
                if (out.partAmt) { p.parts[out.partAmt.i].amt = out.partAmt.v; savePreps(); }
                if (out.serveMl != null) { p.serveMl = out.serveMl; savePreps(); }
                numEdit = null;
                draw();
            };
            body.querySelector('.pz-numset')?.addEventListener('click', commitNum);
            const numIn = body.querySelector('.pz-numin');
            if (numIn) {
                numIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitNum(); } });
                numIn.addEventListener('input', () => numIn.classList.remove('bad'));
                numIn.focus();
                try { numIn.select(); } catch {}
            }
            body.querySelectorAll('.pz-chip[data-amt]').forEach(c => c.addEventListener('click', () => {
                triggerHaptic('light');
                numEdit = null;
                baseAmt = parseFloat(c.getAttribute('data-amt'));
                rememberBase(p.id, baseAmt);
                draw();
            }));
            body.querySelector('.pz-other')?.addEventListener('click', () => {
                triggerHaptic('light');
                const row = body.querySelector('.pz-otherrow');
                row.classList.toggle('hidden');
                if (!row.classList.contains('hidden')) row.querySelector('.pz-otherin').focus();
            });
            const setOther = () => {
                const n = parseFloat(body.querySelector('.pz-otherin').value);
                if (!(n > 0)) return;
                triggerHaptic('light');
                numEdit = null;
                baseAmt = n; rememberBase(p.id, n); draw();
            };
            body.querySelector('.pz-otherset')?.addEventListener('click', setOther);
            body.querySelector('.pz-otherin')?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); setOther(); }
            });
            const fixBtn = body.querySelector('.pz-fixbtn');
            if (fixBtn) fixBtn.addEventListener('click', () => {
                triggerHaptic('light');
                body.querySelector('.pz-fix').classList.toggle('hidden');
                body.querySelector('.pz-fixin')?.focus();
            });
            const fixGo = body.querySelector('.pz-fixgo');
            if (fixGo) fixGo.addEventListener('click', () => {
                triggerHaptic('heavy');
                const cur = parseFloat(body.querySelector('.pz-fixin').value);
                const out = body.querySelector('.pz-fixout');
                // Never assume the pot weighs what the recipe predicted — losses,
                // spills and eyeballed water all move it. Weigh it, type it.
                const wt = parseFloat(body.querySelector('.pz-fixwt').value);
                if (!(wt > 0)) {
                    out.innerHTML = `<div class="ir"><span>Weigh the batch first</span><b>—</b></div>`;
                    return;
                }
                if (!(cur > 0)) { out.innerHTML = ''; return; }
                const target = effBrix(p);
                if (Math.abs(cur - target) < 0.05) {
                    out.innerHTML = `<div class="ir tot"><span>ON TARGET</span><b>${target} Bx</b></div>`;
                } else if (cur > target) {
                    const w = wt * ((cur / target) - 1);
                    out.innerHTML = `<div class="ir"><span>Water to add</span><b>${fmtG(w, 'g')}</b></div>`
                                  + `<div class="ir tot"><span>NEW YIELD</span><b>${fmtG(wt + w, 'g')}</b></div>`;
                } else {
                    // Correct with whatever the prep is actually made of. Adding
                    // dry sugar to a honey syrup would be the wrong ingredient.
                    const richBrix = p.baseBrix || 100;
                    const richName = p.baseBrix ? basePart(p).ing : 'Dry sugar';
                    const add = wt * ((target - cur) / (richBrix - target));
                    out.innerHTML = `<div class="ir"><span>${richName} to add</span><b>${fmtG(add, 'g')}</b></div>`
                                  + `<div class="ir tot"><span>NEW YIELD</span><b>${fmtG(wt + add, 'g')}</b></div>`;
                }
            });
            body.querySelector('.pz-edit').addEventListener('click', () => {
                triggerHaptic('light');
                editingPrep = JSON.parse(JSON.stringify(p));
                renderPreps();
            });
            body.querySelector('.pz-del').addEventListener('click', () => {
                triggerHaptic('light');
                openConfirmModal({
                    title: 'DELETE PREPARATION',
                    message: `Remove "${p.name}"? This deletes it for the whole team.`,
                    confirmLabel: 'DELETE',
                    danger: true,
                    onConfirm: () => {
                        delete prepsData[p.id];
                        openPreps.delete(p.id);
                        savePreps();
                        renderPreps();
                    }
                });
            });
        };
        draw();
        return body;
    }

    function renderPrepForm(list, p) {
        const draw = () => {
            list.innerHTML = `
                <button class="prep-back">‹ ALL PREPARATIONS</button>
                <input type="text" class="premium-text-input pz-f-name" placeholder="Preparation name" value="${(p.name || '').replace(/"/g, '&quot;')}">
                <div class="pz-f-lbl">PARTS — tap ⌾ to set which one you weigh first</div>
                <div class="pz-parts">
                ${(p.parts || []).map((pt, i) => `
                    <div class="pz-part" data-i="${i}">
                        <button class="pz-basepick${i === (p.baseIdx || 0) ? ' on' : ''}" title="Base ingredient">⌾</button>
                        <input type="number" inputmode="decimal" class="pz-f-amt" value="${pt.amt}" placeholder="0">
                        <input type="text" class="pz-f-unit" value="${(pt.unit || '').replace(/"/g, '&quot;')}" placeholder="g">
                        <input type="text" class="pz-f-ing" value="${(pt.ing || '').replace(/"/g, '&quot;')}" placeholder="Ingredient">
                        <button class="pz-lock${pt.locked ? ' on' : ''}" title="Does not scale">${pt.locked ? '🔒' : '🔓'}</button>
                        <button class="pz-rm">✕</button>
                    </div>`).join('')}
                </div>
                <button class="pz-addpart">＋ ADD PART</button>
                <div class="pz-f-lbl">OPTIONAL</div>
                <div class="pz-f-grid">
                    <label>Target Bx<input type="number" inputmode="decimal" class="pz-f-brix" value="${p.brix != null ? p.brix : ''}" placeholder="—"></label>
                    <label>Base Bx<input type="number" inputmode="decimal" class="pz-f-basebrix" value="${p.baseBrix != null ? p.baseBrix : ''}" placeholder="—"></label>
                    <label>Label<input type="text" class="pz-f-strength" value="${(p.strength || '').replace(/"/g, '&quot;')}" placeholder="20% · 48H"></label>
                </div>
                <textarea class="premium-text-input pz-f-method" rows="3" placeholder="Method">${p.method || ''}</textarea>
                <div class="pz-acts"><button class="pz-act pz-cancel">CANCEL</button><button class="pz-act pz-save">SAVE</button></div>`;

            const harvest = () => {
                p.name = list.querySelector('.pz-f-name').value.trim();
                p.parts = [...list.querySelectorAll('.pz-part')].map(row => ({
                    amt: parseFloat(row.querySelector('.pz-f-amt').value) || 0,
                    unit: row.querySelector('.pz-f-unit').value.trim(),
                    ing: row.querySelector('.pz-f-ing').value.trim(),
                    locked: row.querySelector('.pz-lock').classList.contains('on')
                }));
                const b = parseFloat(list.querySelector('.pz-f-brix').value);
                const bb = parseFloat(list.querySelector('.pz-f-basebrix').value);
                if (b > 0) p.brix = b; else delete p.brix;
                if (bb > 0) p.baseBrix = bb; else delete p.baseBrix;
                const st = list.querySelector('.pz-f-strength').value.trim();
                if (st) p.strength = st; else delete p.strength;
                p.method = list.querySelector('.pz-f-method').value.trim();
            };

            list.querySelector('.prep-back').addEventListener('click', () => {
                triggerHaptic('light'); editingPrep = null; renderPreps();
            });
            list.querySelector('.pz-cancel').addEventListener('click', () => {
                triggerHaptic('light'); editingPrep = null; renderPreps();
            });
            list.querySelectorAll('.pz-basepick').forEach(b => b.addEventListener('click', () => {
                triggerHaptic('light');
                harvest();
                p.baseIdx = parseInt(b.closest('.pz-part').getAttribute('data-i'));
                draw();
            }));
            list.querySelectorAll('.pz-lock').forEach(b => b.addEventListener('click', () => {
                triggerHaptic('light'); b.classList.toggle('on');
                b.textContent = b.classList.contains('on') ? '🔒' : '🔓';
            }));
            list.querySelectorAll('.pz-rm').forEach(b => b.addEventListener('click', () => {
                triggerHaptic('light');
                harvest();
                const i = parseInt(b.closest('.pz-part').getAttribute('data-i'));
                if (p.parts.length > 1) {
                    p.parts.splice(i, 1);
                    if ((p.baseIdx || 0) >= p.parts.length) p.baseIdx = p.parts.length - 1;
                    else if (i < (p.baseIdx || 0)) p.baseIdx = (p.baseIdx || 0) - 1;
                }
                draw();
            }));
            list.querySelector('.pz-addpart').addEventListener('click', () => {
                triggerHaptic('light');
                harvest();
                p.parts.push({ amt: 0, unit: 'g', ing: '' });
                draw();
            });
            list.querySelector('.pz-save').addEventListener('click', () => {
                triggerHaptic('heavy');
                harvest();
                if (!p.name) return openAlertModal({ title: 'NAME REQUIRED', message: 'Give the preparation a name.' });
                p.parts = p.parts.filter(x => x.ing);
                if (!p.parts.length) return openAlertModal({ title: 'NO PARTS', message: 'Add at least one ingredient.' });
                if ((p.baseIdx || 0) >= p.parts.length) p.baseIdx = 0;
                p.baseDefault = basePart(p).amt;
                if (!p.order) p.order = prepList().length + 1;
                prepsData[p.id] = p;
                savePreps();
                editingPrep = null;
                openPreps.add(p.id);
                renderPreps();
            });
        };
        draw();
    }

    loadPreps();
    renderPreps();

    // --- SPEC BUILDER ---
    let builderState = { name: '', sections: [{ name: 'MAIN', ingredients: [] }] };
    // 'cocktail' = a drink with MAIN + optional sub-batches.
    // 'batch'    = a standalone batch that isn't owned by any one cocktail;
    //              stored under the reserved owner "Batch — <name>".
    let builderKind = 'cocktail';
    const STANDALONE_OWNER = 'Batch';
    let standaloneBottleML = 700;
    const isStandaloneName = (n) => (n || '').startsWith(STANDALONE_OWNER + ' — ');
    // A "batch" is something you bottle. A Mocktail (or any other named section)
    // is an ALTERNATE RECIPE for the same drink — made per serve, never bottled.
    const BATCH_SECTIONS = ['spirit batch', 'juice batch', 'espresso batch', 'cream', 'cream batch', 'clarified batch'];
    // Anything named "... Batch" is bottle-scaled, so custom batches behave
    // correctly instead of being treated as a per-serve recipe.
    const isBatchSection = (sectionLabel) => {
        const l = (sectionLabel || '').toLowerCase().trim();
        return BATCH_SECTIONS.includes(l) || /\bbatch$/.test(l);
    };
    const isMocktailSection = (sectionLabel) => /mocktail/i.test(sectionLabel || '');
    // A low-ABV swap (e.g. Vodka U21 in place of the spirit) — a recipe, not a batch
    const isU21Section = (sectionLabel) => /^18\+|u21/i.test((sectionLabel || '').trim());
    const standaloneLabel  = (n) => (n || '').replace(STANDALONE_OWNER + ' — ', '');

    function applyBuilderKind() {
        const isBatch = builderKind === 'batch';
        document.querySelectorAll('.spec-kind-pill').forEach(p => {
            p.classList.toggle('active', p.getAttribute('data-kind') === builderKind);
        });
        const nameInput = document.getElementById('builder-name');
        if (nameInput) nameInput.placeholder = isBatch ? 'Batch Name (e.g. Passion+Lem)' : 'Cocktail Name';
        const note = document.getElementById('builder-yield-note');
        if (note) note.innerText = isBatch ? 'STANDALONE BATCH — NOT TIED TO ONE COCKTAIL' : '';
        document.getElementById('standalone-bottle-row')?.classList.toggle('hidden', !isBatch);
        // A standalone batch IS the batch — no sub-batches or extra sections
        document.getElementById('add-batch-btn')?.classList.toggle('hidden', isBatch);
        document.getElementById('add-section-btn')?.classList.toggle('hidden', isBatch);
    }
    // Ten categories is too many to tap through. The pill still cycles, but the
    // caret opens the lot so you can go straight to the one you want.
    function pickCategory(cats, current, apply) {
        openSelectModal('CATEGORY', cats.map(c => ({
            label: (catLabels[c] || c) + (c === current ? '   \u2713' : ''),
            value: c, dot: c
        })), (val) => { if (val !== current) apply(val); });
    }

    // These categories are a short, known list — the bottles on the back bar.
    // Offer them the moment the field is tapped, so they are never typed out.
    const CAT_PRESETS = {
        'bitters-rust':  ['Angostura Bitters', 'Chocolate Bitters', 'Orange Bitters', "Peychaud's Bitters"],
        'tincture-herb': ['Spicy Tincture', 'Vanilla Tincture'],
        'egg-silk':      ['Egg White', 'Aquafaba']
    };

    const CAT_CARET = ' <span class="cat-caret">\u25BE</span>';
    const catLabels = { 'amber-glow': 'SPIRIT', 'neon-cyan': 'LIQUEUR', 'juice-glow': 'JUICE', 'magenta-glow': 'SYRUP', 'coffee-dark': 'ESPRESSO', 'puree-mango': 'PUREE', 'soda-fizz': 'MIXER', 'mixer-fizz': 'MIXER', 'bitters-rust': 'BITTERS', 'tincture-herb': 'TINCTURE', 'egg-silk': 'EGG', 'static-ruby': 'OTHER' };
    // 'clarify' takes a real ml amount (milk for a milk-clarified batch) and
    // scales with the batch, but is EXCLUDED from the yield total — it comes
    // back out as curds, so counting it would corrupt every per-bottle figure.
    const STATIC_UNITS = ['dash', 'squeeze', 'clarify'];
    const isClarify = (x) => x && isDashCat(x.cat) && x.unit === 'clarify';
    const isClarifyRow = (r) => r && isDashCat(r.color) && r.unit === 'clarify';
    // Mixers are normally topped, not measured — but can be given an ml amount
    // when they're part of a batch rather than poured at service.
    const shareCaption = (name, pct, cat) =>
        `= ${mlFromPct(name, pct, cat)} ml of a ${getIngBottleSize(name, cat)} ml bottle`;
    function refreshShareCaption(row, ing) {
        const cap = row.querySelector('.mixer-ml');
        if (cap && ing.unit === '%') cap.textContent = shareCaption(ing.name, parseFloat(ing.amount) || 0, ing.cat);
    }

    function openBottlePicker(name, cat, after) {
        if (!name || !name.trim()) { showToast('Name the ingredient first'); return; }
        const cur = getIngBottleSize(name, cat);
        openSelectModal(`${name.toUpperCase()} BOTTLE`,
            BOTTLE_SIZES.map(n => ({ label: `${n} ml${n === cur ? '  \u2713' : ''}`, value: n })),
            (ml) => { setIngBottleSize(name, parseFloat(ml)); normalisePctRows(); after && after(); },
            {
                placeholder: 'Another size in ml…',
                btnLabel: 'SET',
                onSubmit: (v) => {
                    const ml = parseFloat(v);
                    if (ml > 0) { setIngBottleSize(name, ml); normalisePctRows(); after && after(); }
                }
            });
    }
    // A mixer given as a share of its bottle — "half a ginger beer" — is how
    // these get poured and counted behind the bar. The share rides in `unit`
    // as "50%", which the sheet already carries as free text, so nothing in
    // the backend has to change. `amount` stays millilitres throughout, so
    // every total, ABV and batch sum keeps working untouched.
    const pctFromUnit = (u) => {
        const m = /^(\d+(?:\.\d+)?)\s*%$/.exec(String(u || ''));
        return m ? parseFloat(m[1]) : null;
    };
    const mlFromPct = (name, pct, cat) => Math.round(getIngBottleSize(name, cat) * pct / 100);
    // Change a bottle from 200 to 250 and every spec that pours a share of it
    // follows, because the share is what was stored and the millilitres are
    // worked out again here.
    // In the builder a share is edited as the number you typed, so 50% shows 50
    // in the box with the pill reading %. It becomes millilitres again on save.
    const toBuilderIng = (ing) => {
        const pct = pctFromUnit(ing.unit);
        return pct != null
            ? { amount: pct, name: ing.name, cat: ing.color, unit: '%' }
            : { amount: ing.amount, name: ing.name, cat: ing.color, unit: ing.unit };
    };
    const fromBuilderIng = (ing) => {
        const isPct = ing.unit === '%' && !isDashCat(ing.cat);
        const pct = isPct ? (parseFloat(ing.amount) || 0) : null;
        return {
            amount: isPct ? mlFromPct(ing.name, pct, ing.cat) : parseFloat(ing.amount),
            unit:   isPct ? `${pct}%` : (isDashCat(ing.cat) ? (ing.unit || 'dash')
                                      : (isTopCat(ing.cat) ? (ing.unit || 'top') : ''))
        };
    };
    function normalisePctRows() {
        Object.values(recipeVault || {}).forEach(rows => (rows || []).forEach(r => {
            const pct = pctFromUnit(r.unit);
            if (pct != null) r.amount = mlFromPct(r.name, pct, r.color);
        }));
    }
    // Soda and the other mixers lengthen a drink the same way — topped by eye or
    // measured in ml — so the behaviour is shared and only the label differs.
    const TOP_CATS = ['mixer-fizz', 'soda-fizz'];
    // soda-fizz is retired; anything still carrying it is a mixer, so grouping
    // and filtering must treat the two as one or you get two MIXER headings.
    const catKey = (c) => (c === 'soda-fizz' ? 'mixer-fizz' : c);
    const isTopCat = (c) => TOP_CATS.includes(c);
    const isTopped = (ing) => ing && isTopCat(ing.cat) && (ing.unit || 'top') === 'top';
    const isToppedRow = (row) => row && isTopCat(row.color) && (row.unit || 'top') === 'top';

    // How a drink is made belongs on the spec, not only in the strength sum —
    // it is the first thing anyone reads off a recipe.
    function renderBuilderMethod() {
        const row = document.getElementById('builder-method-row');
        if (!row) return;
        const name = (document.getElementById('builder-name') || {}).value || '';
        if (builderKind === 'batch' || !name.trim()) { row.innerHTML = ''; return; }
        const cur = methodOf(name.trim()).id;
        row.innerHTML = METHODS.map(m =>
            `<button class="builder-method${m.id === cur ? ' on' : ''}" data-m="${m.id}">${m.label}</button>`).join('');
        row.querySelectorAll('.builder-method').forEach(b => b.addEventListener('click', () => {
            triggerHaptic('light');
            setMethod(name.trim(), b.getAttribute('data-m'));
            renderBuilderMethod();
        }));
    }

    // Which shelf a drink belongs on, set where you write the drink rather than
    // found later in a menu. Same shape as the method row below it.
    function renderBuilderType() {
        const row = document.getElementById('builder-type-row');
        if (!row) return;
        const name = (document.getElementById('builder-name') || {}).value || '';
        if (builderKind === 'batch' || !name.trim()) { row.innerHTML = ''; return; }
        const cur = getDrinkType(name.trim());
        const short = { signature: 'SIGNATURE', twist: 'TWIST', classic: 'CLASSIC' };
        row.innerHTML = DRINK_TYPES.map(t =>
            `<button class="builder-method${t === cur ? ' on' : ''}" data-t="${t}">${short[t]}</button>`).join('');
        row.querySelectorAll('.builder-method').forEach(b => b.addEventListener('click', () => {
            triggerHaptic('light');
            setDrinkType(name.trim(), b.getAttribute('data-t'));
            renderBuilderType();
        }));
    }

    function renderBuilder() {
        renderBuilderType();
        renderBuilderMethod();
        const container = document.getElementById('builder-sections');
        if (!container) return;
        container.innerHTML = '';
        builderState.sections.forEach((sec, secIdx) => {
            const sectionEl = document.createElement('div');
            sectionEl.className = 'builder-section';
            sectionEl.innerHTML = `
                <div class="builder-section-header">
                    <span class="builder-section-title">${
                        isMocktailSection(sec.name)
                            ? getMocktailName(capitalize((document.getElementById('builder-name')?.value || '').trim()) || 'Mocktail').toUpperCase()
                            : sec.name
                    }</span>
                    ${(secIdx > 0 && isBatchSection(sec.name))
                        ? `<button class="builder-section-rename" aria-label="Rename ${sec.name}">✎</button>` : ''}
                    ${(secIdx > 0 && isMocktailSection(sec.name))
                        ? `<button class="builder-mocktail-name" aria-label="Name this mocktail">✎ name</button>` : ''}
                    ${(secIdx > 0 && isBatchSection(sec.name))
                        ? `<button class="builder-section-yield" aria-label="Measured yield for ${sec.name}">${sec.yieldML ? sec.yieldML + 'ml yield' : '+ yield'}</button>` : ''}
                    ${(secIdx > 0 && isBatchSection(sec.name))
                        ? `<button class="builder-section-size" aria-label="Bottle size for ${sec.name}">${sec.bottleML || getBatchSize(`${(document.getElementById('builder-name')?.value || '').trim()} — ${sec.name}`)}ml</button>` : ''}
                    ${secIdx > 0 ? '<button class="builder-section-remove">×</button>' : ''}
                </div>
                <div class="builder-rows"></div>
                <button class="builder-add-ing">＋ INGREDIENT</button>
                ${(secIdx > 0 && !isBatchSection(sec.name))
                    ? '<button class="builder-use-batch">＋ USE BATCH</button>' : ''}
            `;
            const rowsEl = sectionEl.querySelector('.builder-rows');
            sec.ingredients.forEach((ing, ingIdx) => {
                const row = document.createElement('div');
                row.className = 'builder-row' + (isDashCat(ing.cat) ? ' has-step' : '');
                
                let amountHtml = '', asMlCap = '';
                if (isDashCat(ing.cat)) {
                    const u = ing.unit || 'dash';
                    // 'top' has no meaningful count — hide the number input entirely
                    const countInput = u === 'top' ? ''
                        : u === 'clarify'
                            ? `<input type="number" class="builder-row-amount" value="${ing.amount || ''}" placeholder="0">`
                            : `<span class="static-step"><button class="ss-btn" data-d="-1">−</button><span class="ss-n">${ing.amount || 0}</span><button class="ss-btn" data-d="1">+</button></span>`;
                    amountHtml = `
                        <div style="display:flex; align-items:center; gap:4px; margin-right:4px;">
                           ${countInput}
                           <button class="unit-pill" data-unit="${u}">${u}</button>
                        </div>
                    `;
                } else if (isTopCat(ing.cat)) {
                    const mu = ing.unit || 'top';
                    // At %, the resolved millilitres sit beside the box — a wrong
                    // bottle size shows up here rather than inside an ABV later.
                    asMlCap = mu === '%'
                        ? `${mlFromPct(ing.name, parseFloat(ing.amount) || 0, ing.cat)}` : '';
                    amountHtml = `
                        <div style="display:flex; align-items:center; gap:4px; margin-right:4px;">
                           ${mu !== 'top' ? `<input type="number" class="builder-row-amount" value="${ing.amount || ''}" placeholder="0">` : ''}
                           <button class="unit-pill mixer-unit ${ing.cat}" data-unit="${mu}">${mu}</button>
                        </div>
                    `;
                } else {
                    const pu = ing.unit === '%' ? '%' : 'ml';
                    asMlCap = pu === '%'
                        ? `${mlFromPct(ing.name, parseFloat(ing.amount) || 0, ing.cat)}` : '';
                    amountHtml = `
                        <div style="display:flex; align-items:center; gap:4px; margin-right:4px;">
                           <input type="number" class="builder-row-amount" value="${ing.amount || ''}" placeholder="0">
                           <button class="unit-pill mixer-unit plain ${ing.cat}" data-unit="${pu}">${pu}</button>
                        </div>
                    `;
                }
                
                row.innerHTML = `
                    ${amountHtml}
                    <input type="text" class="builder-row-name" autocomplete="off" value="${(ing.name || '').replace(/"/g, '&quot;')}" placeholder="Ingredient">
                    <button class="builder-row-cat ${ing.cat}">${catLabels[ing.cat] || 'SPIRIT'}${CAT_CARET}</button>
                    <button class="builder-row-remove">×</button>
                    ${asMlCap ? `<button class="mixer-ml">${shareCaption(ing.name, parseFloat(ing.amount) || 0, ing.cat)}</button>` : ''}
                `;
                
                if (isDashCat(ing.cat)) {
                    const clarInput = row.querySelector('.builder-row-amount');
                    if (clarInput) clarInput.addEventListener('input', e => {
                        builderState.sections[secIdx].ingredients[ingIdx].amount = parseFloat(e.target.value) || 0;
                    });
                    row.querySelectorAll('.ss-btn').forEach(b => {
                        b.addEventListener('click', (e) => {
                            e.preventDefault();
                            triggerHaptic('light');
                            const d = parseInt(b.getAttribute('data-d'));
                            const t = builderState.sections[secIdx].ingredients[ingIdx];
                            t.amount = Math.max(0, (parseFloat(t.amount) || 0) + d);
                            const n = row.querySelector('.ss-n');
                            if (n) n.innerText = t.amount;
                        });
                    });
                    const unitPill = row.querySelector('.unit-pill');
                    if (unitPill) {
                        unitPill.addEventListener('click', (e) => {
                            triggerHaptic('light');
                            let currIdx = STATIC_UNITS.indexOf(e.target.dataset.unit || 'dash');
                            const nextUnit = STATIC_UNITS[(currIdx + 1) % STATIC_UNITS.length];
                            const t = builderState.sections[secIdx].ingredients[ingIdx];
                            t.unit = nextUnit;
                            // 'top' has no count; 'squeeze' is almost always one (an egg white)
                            if (nextUnit === 'top') t.amount = 1;
                            else if (nextUnit === 'squeeze') t.amount = t.amount || 1;
                            else if (!t.amount) t.amount = 1;
                            renderBuilder();
                        });
                    }
                } else {
                    const amtEl = row.querySelector('.builder-row-amount');   // absent on topped mixers
                    if (amtEl) amtEl.addEventListener('input', e => {
                        const t = builderState.sections[secIdx].ingredients[ingIdx];
                        t.amount = parseFloat(e.target.value) || 0;
                        refreshShareCaption(row, t);
                    });
                }
                {
                    const cap = row.querySelector('.mixer-ml');
                    if (cap) cap.addEventListener('click', () => {
                        const t = builderState.sections[secIdx].ingredients[ingIdx];
                        triggerHaptic('light');
                        openBottlePicker(t.name, t.cat, renderBuilder);
                    });
                    const mixPill = row.querySelector('.mixer-unit');
                    if (mixPill) mixPill.addEventListener('click', () => {
                        triggerHaptic('light');
                        const t = builderState.sections[secIdx].ingredients[ingIdx];
                        const units = isTopCat(t.cat) ? MIXER_UNITS : PLAIN_UNITS;
                        const i = units.indexOf(t.unit || units[0]);
                        t.unit = units[(i + 1) % units.length];
                        if (t.unit === 'top') t.amount = 1;      // keeps it past the save filter
                        else if (t.unit === '%') t.amount = 50;  // half a bottle, the usual case
                        else if (!t.amount || t.amount <= 100) t.amount = mlFromPct(t.name, t.amount || 100, t.cat);
                        renderBuilder();
                    });
                }
                
                attachIngredientSuggestions(row.querySelector('.builder-row-name'), (picked, cat) => {
                    const ing2 = builderState.sections[secIdx].ingredients[ingIdx];
                    ing2.name = picked;
                    if (cat) ing2.cat = cat;
                    renderBuilder();
                }, () => builderState.sections[secIdx].ingredients[ingIdx].cat);
                row.querySelector('.builder-row-name').addEventListener('input', e => {
                    const val = e.target.value;
                    builderState.sections[secIdx].ingredients[ingIdx].name = val;
                    refreshShareCaption(row, builderState.sections[secIdx].ingredients[ingIdx]);
                    if (!val.trim()) return;
                    const currentCat = builderState.sections[secIdx].ingredients[ingIdx].cat;
                    // Shelf hit wins (preserves overrides like Yuzu = LIQUEUR). Else fall back to keyword detection.
                    let detectedCat = null;
                    let shelfHit = false;
                    if (typeof shelfData !== 'undefined') {
                        const shelfMatch = Object.keys(shelfData).find(k => k.toLowerCase() === val.toLowerCase().trim());
                        if (shelfMatch) { detectedCat = shelfData[shelfMatch].category; shelfHit = true; }
                    }
                    if (!shelfHit) detectedCat = categorizeIngredient(val);
                    // Shelf hits always apply. Keyword fallback only when row is still at default amber-glow (don't override manual cycling).
                    const shouldUpdate = detectedCat && detectedCat !== currentCat && (shelfHit || currentCat === 'amber-glow');
                    if (shouldUpdate) {
                        builderState.sections[secIdx].ingredients[ingIdx].cat = detectedCat;
                        if (isDashCat(detectedCat) !== isDashCat(currentCat)) {
                            renderBuilder();
                        } else {
                            const catBtn = row.querySelector('.builder-row-cat');
                            catBtn.className = `builder-row-cat ${detectedCat}`;
                            catBtn.innerHTML = (catLabels[detectedCat] || 'SPIRIT') + CAT_CARET;
                        }
                    }
                });
                row.querySelector('.builder-row-cat').addEventListener('click', (ev) => {
                triggerHaptic('light');
                const cats = ['amber-glow', 'neon-cyan', 'juice-glow', 'mixer-fizz', 'puree-mango', 'magenta-glow', 'coffee-dark', 'bitters-rust', 'tincture-herb', 'egg-silk', 'static-ruby'];
                const current = builderState.sections[secIdx].ingredients[ingIdx].cat;
                if (ev.target.closest('.cat-caret')) { pickCategory(cats, current, applyCat); return; }
                applyCat(cats[(cats.indexOf(current) + 1) % cats.length]);
                function applyCat(next) {
                    builderState.sections[secIdx].ingredients[ingIdx].cat = next;
                    if (isTopCat(next)) {
                        const t = builderState.sections[secIdx].ingredients[ingIdx];
                        if (!t.unit || !MIXER_UNITS.includes(t.unit)) { t.unit = 'top'; t.amount = 1; }
                        renderBuilder();
                        return;
                    }
                    if (isDashCat(next) && !builderState.sections[secIdx].ingredients[ingIdx].amount) {
                        builderState.sections[secIdx].ingredients[ingIdx].amount = 1;
                    }
                    if (isDashCat(next) || isDashCat(current)) {
                        renderBuilder(); // Re-render to toggle the static input UI
                    } else {
                        const btn = row.querySelector('.builder-row-cat');
                        btn.className = `builder-row-cat ${next}`;
                        btn.innerHTML = catLabels[next] + CAT_CARET;
                    }
                }
                });
                row.querySelector('.builder-row-remove').addEventListener('click', () => {
                    triggerHaptic('light');
                    builderState.sections[secIdx].ingredients.splice(ingIdx, 1);
                    renderBuilder();
                });
                rowsEl.appendChild(row);
            });
            sectionEl.querySelector('.builder-add-ing').addEventListener('click', () => {
                triggerHaptic('light');
                builderState.sections[secIdx].ingredients.push({ amount: 0, name: '', cat: 'amber-glow' });
                renderBuilder();
            });
            // Recipe sections (Mocktail etc) can POUR FROM a batch — the batch recipe
            // stays in one place and the section just references it.
            const useBatchBtn = sectionEl.querySelector('.builder-use-batch');
            if (useBatchBtn) {
                useBatchBtn.addEventListener('click', () => {
                    triggerHaptic('light');
                    const opts = [];
                    // batches defined in this spec
                    builderState.sections.forEach(s => {
                        if (s.name !== 'MAIN' && isBatchSection(s.name)) opts.push({ label: s.name, value: s.name });
                    });
                    // standalone batches
                    Object.keys(recipeVault || {}).filter(isStandaloneName).forEach(n => {
                        opts.push({ label: standaloneLabel(n), value: standaloneLabel(n) });
                    });
                    if (!opts.length) {
                        openAlertModal({ title: 'NO BATCHES', message: 'Add a batch to this spec first, or create a standalone batch.' });
                        return;
                    }
                    openSelectModal('POUR FROM BATCH', opts, (val, label) => {
                        setTimeout(() => {
                            openNumberModal(`POUR OF ${label.toUpperCase()}`, 60, 'ml', (ml) => {
                                const ings = builderState.sections[secIdx].ingredients;
                                const existing = ings.find(i => (i.name || '').toLowerCase() === label.toLowerCase());
                                const cat = /juice|mocktail/i.test(label) ? 'juice-glow' : 'amber-glow';
                                if (existing) { existing.amount = ml; existing.cat = cat; }
                                else ings.push({ amount: ml, name: label, cat });
                                renderBuilder();
                            });
                        }, 350);
                    });
                });
            }

            const mockNameBtn = sectionEl.querySelector('.builder-mocktail-name');
            if (mockNameBtn) {
                mockNameBtn.addEventListener('click', () => {
                    triggerHaptic('light');
                    const cocktailNow = capitalize((document.getElementById('builder-name')?.value || '').trim());
                    if (!cocktailNow) {
                        openAlertModal({ title: 'NAME FIRST', message: 'Give the cocktail a name before naming its mocktail.' });
                        return;
                    }
                    openSelectModal('MOCKTAIL NAME', [], null, {
                        placeholder: 'Mocktail name…',
                        btnLabel: 'SET',
                        prefill: hasCustomMocktailName(cocktailNow) ? getMocktailName(cocktailNow) : '',
                        onSubmit: (v) => {
                            setMocktailName(cocktailNow, capitalize((v || '').trim()));
                            renderBuilder();
                            renderVault();
                        }
                    });
                });
            }

            const renameBtn = sectionEl.querySelector('.builder-section-rename');
            if (renameBtn) {
                renameBtn.addEventListener('click', () => {
                    triggerHaptic('light');
                    openSelectModal('BATCH NAME', [], null, {
                        placeholder: 'e.g. Cherry Clarified',
                        btnLabel: 'RENAME',
                        prefill: sec.name,
                        onSubmit: (v) => {
                            let nm = capitalize((v || '').trim());
                            if (!nm) return;
                            // keep it recognised as a batch so it stays bottle-scaled
                            if (!isBatchSection(nm)) nm = `${nm} Batch`;
                            const old = builderState.sections[secIdx].name;
                            builderState.sections[secIdx].name = nm;
                            // carry the MAIN reference across
                            const mainSec = builderState.sections.find(s => s.name === 'MAIN');
                            if (mainSec) {
                                const ref = mainSec.ingredients.find(i => (i.name || '').toLowerCase() === old.toLowerCase());
                                if (ref) ref.name = nm;
                            }
                            renderBuilder();
                        }
                    });
                });
            }
            const yieldBtn = sectionEl.querySelector('.builder-section-yield');
            if (yieldBtn) {
                yieldBtn.addEventListener('click', () => {
                    triggerHaptic('light');
                    const cocktailNow = (document.getElementById('builder-name')?.value || '').trim();
                    const cur = sec.yieldML || getBatchYield(`${cocktailNow} — ${sec.name}`) || (sec.bottleML || BATCH_BOTTLE_ML);
                    openNumberModal(`${sec.name.toUpperCase()} YIELD`, cur, 'ml', (ml) => {
                        builderState.sections[secIdx].yieldML = ml;
                        renderBuilder();
                    });
                });
            }
            const sizeBtn = sectionEl.querySelector('.builder-section-size');
            if (sizeBtn) {
                sizeBtn.addEventListener('click', () => {
                    triggerHaptic('light');
                    const cocktailNow = (document.getElementById('builder-name')?.value || '').trim();
                    const current = sec.bottleML || getBatchSize(`${cocktailNow} — ${sec.name}`);
                    openNumberModal(`${sec.name.toUpperCase()} BOTTLE`, current, 'ml', (ml) => {
                        builderState.sections[secIdx].bottleML = ml;
                        renderBuilder();
                    });
                });
            }
            if (secIdx > 0) {
                sectionEl.querySelector('.builder-section-remove').addEventListener('click', () => {
                    openConfirmModal({
                        title: 'REMOVE SECTION',
                        message: `Remove "${sec.name}"? Ingredients in it will be lost.`,
                        confirmLabel: 'REMOVE',
                        danger: true,
                        onConfirm: () => {
                            builderState.sections.splice(secIdx, 1);
                            renderBuilder();
                        }
                    });
                });
            }
            container.appendChild(sectionEl);
        });
    }

    function resetBuilder() {
        builderState = { name: '', sections: [{ name: 'MAIN', ingredients: [] }] };
        builderKind = 'cocktail';
        standaloneBottleML = 700;
        const sbi = document.getElementById('standalone-bottle-input');
        if (sbi) sbi.value = 700;
        applyBuilderKind();
        const nameInput = document.getElementById('builder-name');
        if (nameInput) nameInput.value = '';
        editingCocktailName = null;
        if (typeof closeBatchBuilder === 'function') closeBatchBuilder();
        renderBuilder();
        if (typeof collapseSpecBuilder === 'function') collapseSpecBuilder();
    }

    // Section category rules for auto-sweep pre-ticking (Cream is fuzzy — name-matched)
    const SECTION_SWEEP_RULES = {
        'Spirit Batch': (ing) => ['amber-glow', 'neon-cyan', 'magenta-glow'].includes(ing.cat),
        'Juice Batch':  (ing) => ['juice-glow', 'puree-mango', 'magenta-glow'].includes(ing.cat),
        'Mocktail':     (ing) => ['juice-glow', 'puree-mango', 'magenta-glow'].includes(ing.cat),
        'Cream':        (ing) => /cream|milk|coconut|dairy/i.test(ing.name || '') || ing.cat === 'magenta-glow',
        'Clarified Batch': () => true
    };

    // Checklist modal: pick MAIN ingredients to move into a new section.
    // preTicked = indices into MAIN suggested by the sweep rule.
    function openSectionPicker(sectionName, preTicked) {
        const mainSec = builderState.sections.find(s => s.name === 'MAIN');
        const pool = mainSec ? mainSec.ingredients.filter(i => i.name && i.name.trim()) : [];
        if (pool.length === 0) {
            // nothing to pick from — just create the empty section
            builderState.sections.push({ name: sectionName, ingredients: [] });
            renderBuilder();
            return;
        }
        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = `MOVE INTO ${sectionName.toUpperCase()}`;
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const ticked = new Set(preTicked);
        pool.forEach((ing, i) => {
            const item = document.createElement('div');
            item.className = 'modal-item';
            item.style.display = 'flex';
            item.style.justifyContent = 'space-between';
            item.style.alignItems = 'center';
            const check = () => `<span style="color: var(--nodee-gold); font-weight: 900;">${ticked.has(i) ? '✓' : ''}</span>`;
            item.innerHTML = `<span>${ing.name}</span>${check()}`;
            if (ticked.has(i)) item.style.borderColor = 'rgba(200, 169, 126, 0.5)';
            item.onclick = () => {
                triggerHaptic('light');
                if (ticked.has(i)) ticked.delete(i); else ticked.add(i);
                item.innerHTML = `<span>${ing.name}</span>${check()}`;
                item.style.borderColor = ticked.has(i) ? 'rgba(200, 169, 126, 0.5)' : '';
            };
            list.appendChild(item);
        });
        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        actions.innerHTML = `<button class="btn-secondary">SKIP</button><button class="btn-primary">MOVE SELECTED</button>`;
        actions.children[0].addEventListener('click', () => {
            triggerHaptic('light');
            builderState.sections.push({ name: sectionName, ingredients: [] });
            closeSelectModal();
            renderBuilder();
        });
        actions.children[1].addEventListener('click', () => {
            triggerHaptic('heavy');
            const sec = { name: sectionName, ingredients: [] };
            // splice from MAIN highest-index-first so indices stay valid
            const chosen = [...ticked].sort((a, b) => b - a);
            const mainIngs = mainSec.ingredients;
            // map pool indices back to actual MAIN indices (pool filtered empties)
            const poolToMain = [];
            let pi = 0;
            mainIngs.forEach((ing, mi) => { if (ing.name && ing.name.trim()) { poolToMain[pi] = mi; pi++; } });
            chosen.forEach(poolIdx => {
                const mainIdx = poolToMain[poolIdx];
                sec.ingredients.unshift(mainIngs.splice(mainIdx, 1)[0]);
            });
            builderState.sections.push(sec);
            closeSelectModal();
            renderBuilder();
        });
        list.appendChild(actions);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    const addSectionBtn = document.getElementById('add-section-btn');
    if (addSectionBtn) {
        addSectionBtn.addEventListener('click', () => {
            triggerHaptic('light');
            const presets = [
                { label: 'Spirit Batch', value: 'Spirit Batch' },
                { label: 'Juice Batch', value: 'Juice Batch' },
                { label: 'Cream', value: 'Cream' },
                { label: 'Clarified Batch', value: 'Clarified Batch' },
                { label: 'Mocktail', value: 'Mocktail' },
                { label: '18+ Version', value: '18+' }
            ];
            openSelectModal('ADD SECTION', presets,
                (val) => {
                    // Known type: auto-sweep suggests ticks, checklist confirms
                    const mainSec = builderState.sections.find(s => s.name === 'MAIN');
                    const rule = SECTION_SWEEP_RULES[val];
                    const pre = [];
                    if (mainSec && rule) {
                        let pi = 0;
                        mainSec.ingredients.forEach(ing => {
                            if (ing.name && ing.name.trim()) {
                                if (rule(ing)) pre.push(pi);
                                pi++;
                            }
                        });
                    }
                    // Only batches are built from MAIN's ingredients. A Mocktail (or any
                    // other recipe section) is written from scratch — no picker.
                    if (isBatchSection(val)) setTimeout(() => openSectionPicker(val, pre), 350);
                    else { builderState.sections.push({ name: val, ingredients: [] }); renderBuilder(); }
                },
                {
                    placeholder: 'Or type custom section name…',
                    btnLabel: 'ADD CUSTOM',
                    onSubmit: (val) => {
                        // Custom: no rule — checklist opens unticked
                        const custom = capitalize(val);
                        if (isBatchSection(custom)) setTimeout(() => openSectionPicker(custom, []), 350);
                        else { builderState.sections.push({ name: custom, ingredients: [] }); renderBuilder(); }
                    }
                }
            );
        });
    }

    // One place writes a spec, whoever asked for it — the builder's own button
    // or the clarification bench. Two write paths to a sheet is how specs rot.
    async function saveSpecFromBuilder() {
        triggerHaptic('heavy');
        const name = capitalize(document.getElementById('builder-name').value.trim());
        if (!name) {
            openAlertModal({ title: 'NAME REQUIRED', message: 'Add a cocktail name before saving.' });
            return;
        }
        const payload = [];
        // Standalone batch: everything lands under "Batch — <name>"
        if (builderKind === 'batch') {
            const fullName = `${STANDALONE_OWNER} — ${name}`;
            const mainSec = builderState.sections.find(s => s.name === 'MAIN') || builderState.sections[0];
            (mainSec ? mainSec.ingredients : []).forEach(ing => {
                // Static rows (dash / squeeze / top) are counted, not measured —
                // they can sit at 0 and must NOT be silently dropped on save.
                const isStatic = isDashCat(ing.cat);
                if (!ing.name.trim()) return;
                if (!isStatic && !ing.amount) return;
                payload.push({
                    cocktailName: fullName,
                    ingredientName: capitalize(ing.name.trim()),
                    amount: isStatic ? (parseFloat(ing.amount) || 1) : fromBuilderIng(ing).amount,
                    bottleSize: 0,
                    categoryTag: ing.cat,
                    unit: fromBuilderIng(ing).unit
                });
            });
            setBatchMode(fullName, 'bottle');
            setBatchSize(fullName, standaloneBottleML || 700);
            if (payload.length === 0) {
                openAlertModal({ title: 'NO INGREDIENTS', message: 'Add at least one ingredient with name and amount.' });
                return;
            }
            showLoader("SAVING BATCH…");
            try {
                const toDelete = editingCocktailName ? [editingCocktailName] : [fullName];
                for (const n of toDelete) {
                    await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: n }) });
                }
                await fetch(API_URL, { method: 'POST', body: JSON.stringify(payload) });
                resetBuilder();
                await loadVault();
            } catch (e) {
                hideLoader();
                openAlertModal({ title: 'SAVE FAILED', message: 'Something went wrong. Please try again.' });
            }
            return;
        }
        builderState.sections.forEach(sec => {
            const sectionName = sec.name === 'MAIN' ? name : `${name} — ${sec.name}`;
            // Remember the bottle size entered in the builder header
            if (sec.name !== 'MAIN' && sec.yieldML) setBatchYield(sectionName, sec.yieldML);
            if (sec.name !== 'MAIN' && sec.bottleML) {
                setBatchSize(sectionName, sec.bottleML);
                setBatchMode(sectionName, getBatchMode(sectionName) || 'drink');
            }
            sec.ingredients.forEach(ing => {
                // Static rows (dash / squeeze / top) are counted, not measured —
                // they can sit at 0 and must NOT be silently dropped on save.
                const isStatic = isDashCat(ing.cat);
                if (!ing.name.trim()) return;
                if (!isStatic && !ing.amount) return;
                payload.push({
                    cocktailName: sectionName,
                    ingredientName: capitalize(ing.name.trim()),
                    amount: isStatic ? (parseFloat(ing.amount) || 1) : fromBuilderIng(ing).amount,
                    bottleSize: 0,
                    categoryTag: ing.cat,
                    unit: fromBuilderIng(ing).unit
                });
            });
        });
        if (payload.length === 0) {
            openAlertModal({ title: 'NO INGREDIENTS', message: 'Add at least one ingredient with name and amount.' });
            return;
        }
        showLoader("SAVING SPEC…");
        try {
            if (editingCocktailName) {
                const toDelete = [editingCocktailName, ...Object.keys(recipeVault).filter(n => n.startsWith(editingCocktailName + ' — '))];
                for (const n of toDelete) {
                    await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: n }) });
                }
            }
            await fetch(API_URL, { method: 'POST', body: JSON.stringify(payload) });
            resetBuilder();
            await loadVault();
            showToast(`Saved "${name}"`);
        } catch (e) {
            hideLoader();
            openAlertModal({ title: 'SAVE FAILED', message: 'Something went wrong. Please try again.' });
        }
    }

    const saveSpecBtn = document.getElementById('save-spec-btn');
    if (saveSpecBtn) {
        saveSpecBtn.addEventListener('click', saveSpecFromBuilder);
    }


    // --- BATCH BUILDER ---
    let batchBuilderState = null;

    function openBatchBuilder() {
        // Smart default: open to the first unused batch type (Spirit → Juice → Espresso → Mocktail)
        const typeOrder = ['Spirit Batch', 'Juice Batch', 'Espresso Batch', 'Mocktail'];
        const defaultType = typeOrder.find(t => !builderState.sections.find(s => s.name === t)) || 'Spirit Batch';
        batchBuilderState = { type: defaultType, customType: '', ingredients: [], perDrink: 0, mode: 'bottle', bottleML: BATCH_BOTTLE_ML };
        
        const addBtn = document.getElementById('add-batch-btn');
        if (addBtn) addBtn.classList.add('hidden');
        
        sweepIntoBatch(defaultType);
        renderBuilder();
        renderBatchForm();
    }

    // Shared sweep — sweeps MAIN into the batch, merges existing sub-section, fills placeholders if empty
    function sweepIntoBatch(targetType) {
        const mainSec = builderState.sections.find(s => s.name === 'MAIN');
        
        let allowed = ['amber-glow', 'neon-cyan', 'juice-glow', 'mixer-fizz', 'puree-mango', 'magenta-glow', 'coffee-dark'];
        if (BATCH_CONFIG[targetType]) allowed = BATCH_CONFIG[targetType].allowedCategories;
        else if (targetType === 'Mocktail') allowed = ['juice-glow', 'puree-mango', 'magenta-glow', 'mixer-fizz'];
        
        // Build exclusion sets: names already in OTHER sub-batches, plus all sub-batch names (so refs don't pull in as constituents)
        const inOtherBatch = new Set();
        const subSectionNames = new Set();
        builderState.sections.forEach(s => {
            if (s.name === 'MAIN') return;
            subSectionNames.add(s.name.toLowerCase());
            if (s.name === targetType) return;
            s.ingredients.forEach(i => { if (i.name) inOtherBatch.add(i.name.toLowerCase().trim()); });
        });
        
        // Sweep MAIN — no amount filter; pull anything with right cat, skip batch refs and cross-batch dupes
        if (mainSec) {
            for (let i = mainSec.ingredients.length - 1; i >= 0; i--) {
                const ing = mainSec.ingredients[i];
                if (!ing.name || !ing.name.trim()) continue;
                if (!allowed.includes(ing.cat)) continue;
                const lowName = ing.name.toLowerCase().trim();
                if (subSectionNames.has(lowName)) continue;
                if (inOtherBatch.has(lowName)) continue;
                batchBuilderState.ingredients.unshift(mainSec.ingredients.splice(i, 1)[0]);
            }
        }
        
        // Merge existing sub-section ingredients (handles re-opening / editing an already-created batch)
        const existingSub = builderState.sections.find(s => s.name === targetType);
        if (existingSub && existingSub.ingredients.length > 0) {
            const haveNames = new Set(batchBuilderState.ingredients.map(i => (i.name || '').toLowerCase().trim()));
            existingSub.ingredients.forEach(i => {
                const lowName = (i.name || '').toLowerCase().trim();
                if (lowName && !haveNames.has(lowName)) {
                    batchBuilderState.ingredients.push({ amount: i.amount, name: i.name, cat: i.cat, unit: i.unit });
                }
            });
        }
        
        // Placeholder fallback if still empty — skip placeholders whose category is already in another sub-batch
        if (batchBuilderState.ingredients.length === 0) {
            const catsInOtherBatch = new Set();
            builderState.sections.forEach(s => {
                if (s.name === 'MAIN' || s.name === targetType) return;
                s.ingredients.forEach(i => catsInOtherBatch.add(i.cat));
            });
            if (targetType === 'Juice Batch' || targetType === 'Mocktail') {
                batchBuilderState.ingredients.push({ amount: 0, name: 'Juice', cat: 'juice-glow' });
                if (!catsInOtherBatch.has('puree-mango')) batchBuilderState.ingredients.push({ amount: 0, name: 'Puree', cat: 'puree-mango' });
                if (!catsInOtherBatch.has('magenta-glow')) batchBuilderState.ingredients.push({ amount: 0, name: 'Syrup', cat: 'magenta-glow' });
            } else {
                const defCat = allowed[0] || 'amber-glow';
                const batchNameMap = { 'coffee-dark': 'Espresso', 'juice-glow': 'Juice', 'magenta-glow': 'Syrup', 'puree-mango': 'Puree' };
                batchBuilderState.ingredients.push({ amount: 0, name: batchNameMap[defCat] || '', cat: defCat });
            }
            batchBuilderState.perDrink = 0;
        } else {
            // Prefer existing MAIN ref's amount (preserves pour size on edit); else sum constituents
            const mainRef = mainSec && mainSec.ingredients.find(i => i.name && i.name.toLowerCase().trim() === targetType.toLowerCase());
            if (mainRef && mainRef.amount > 0) {
                batchBuilderState.perDrink = mainRef.amount;
            } else {
                batchBuilderState.perDrink = batchBuilderState.ingredients.filter(i => !isDashCat(i.cat) && !isTopped(i)).reduce((sum, ing) => sum + (ing.amount || 0), 0);
            }
        }
    }

    function closeBatchBuilder() {
        if (batchBuilderState) {
            const mainSec = builderState.sections.find(s => s.name === 'MAIN');
            if (mainSec) {
                batchBuilderState.ingredients.forEach(ing => {
                    if (ing.name.trim()) mainSec.ingredients.push(ing);
                });
                renderBuilder();
            }
        }
        batchBuilderState = null;
        const c = document.getElementById('batch-form-container');
        if (c) c.innerHTML = '';
        
        const addBtn = document.getElementById('add-batch-btn');
        if (addBtn) addBtn.classList.remove('hidden');
    }

    function confirmBatchBuilder() {
        if (!batchBuilderState) return;
        const validIngs = batchBuilderState.ingredients.filter(i => i.name.trim() && i.amount > 0);
        if (validIngs.length === 0) return openAlertModal("Add at least one constituent ingredient with name and amount.");
        
        const perDrink = batchBuilderState.perDrink;
        if (!perDrink || perDrink <= 0) return openAlertModal("Set a service pour amount greater than 0.");
        
        const batchName = batchBuilderState.type === 'Custom'
            ? capitalize(batchBuilderState.customType.trim())
            : batchBuilderState.type;
        if (!batchName) return openAlertModal("Pick a batch type or enter a custom name.");
        // Remember how this batch was defined so the prep card renders it correctly
        const cocktailNameNow = capitalize((document.getElementById('builder-name').value || '').trim());
        if (cocktailNameNow) {
            const fullBatchName = `${cocktailNameNow} — ${batchBuilderState.type === 'Custom' ? capitalize(batchBuilderState.customType.trim()) : batchBuilderState.type}`;
            setBatchMode(fullBatchName, batchBuilderState.mode);
            if (batchBuilderState.mode === 'bottle') setBatchSize(fullBatchName, batchBuilderState.bottleML || BATCH_BOTTLE_ML);
        }
        const categoryMap = { 'Spirit Batch': 'amber-glow', 'Juice Batch': 'juice-glow', 'Espresso Batch': 'coffee-dark', 'Mocktail': 'juice-glow' };
        const mainCat = categoryMap[batchName] || 'amber-glow';
        let subSection = builderState.sections.find(s => s.name === batchName);
        if (!subSection) {
            subSection = { name: batchName, ingredients: [] };
            builderState.sections.push(subSection);
        }
        
        // Clear existing ingredients to prevent duplication on edit
        subSection.ingredients = []; 
        
        validIngs.forEach(i => {
            subSection.ingredients.push({ amount: i.amount, name: capitalize(i.name.trim()), cat: i.cat, unit: i.unit });
        });
        const mainSection = builderState.sections.find(s => s.name === 'MAIN');
        if (mainSection) {
            const existing = mainSection.ingredients.find(i => i.name && i.name.toLowerCase() === batchName.toLowerCase());
            if (existing) { existing.amount = perDrink; existing.cat = mainCat; }
            else { mainSection.ingredients.push({ amount: perDrink, name: batchName, cat: mainCat }); }
        }
                
        batchBuilderState.ingredients = [];
        closeBatchBuilder();
        renderBuilder();
        
        const scrollArea = document.getElementById('scroll-area');
        if (scrollArea) scrollArea.scrollTop = 0;
    }

    function renderBatchForm() {
        const container = document.getElementById('batch-form-container');
        if (!container) return;
        if (!batchBuilderState) { container.innerHTML = ''; return; }
        const types = ['Spirit Batch', 'Juice Batch', 'Clarified Batch', 'Espresso Batch'];
        
        container.innerHTML = `
            <div class="batch-form">
                <h4 class="batch-form-title">NEW BATCH</h4>
                <input type="text" class="premium-text-input batch-name-input" placeholder="Batch name" value="${(batchBuilderState.type === 'Custom' ? batchBuilderState.customType : batchBuilderState.type).replace(/"/g, '&quot;')}">
                <div class="batch-type-pills">
                    ${types.map(t => `<button class="batch-type-pill ${batchBuilderState.type === t ? 'active' : ''}" data-type="${t}">${t.replace(' Batch', '')}</button>`).join('')}
                </div>
                <div class="batch-mode-pills">
                    <button class="batch-mode-pill ${batchBuilderState.mode === 'bottle' ? 'active' : ''}" data-mode="bottle">PER BOTTLE</button>
                    <button class="batch-mode-pill ${batchBuilderState.mode === 'drink' ? 'active' : ''}" data-mode="drink">PER DRINK</button>
                </div>
                ${batchBuilderState.mode === 'bottle' ? `
                <div class="batch-bottle-row">
                    <span class="text-muted text-xs">BOTTLE SIZE:</span>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <input type="number" id="batch-bottle-input" class="batch-per-drink-input" value="${batchBuilderState.bottleML}">
                        <span class="batch-per-drink-suffix">ml</span>
                    </div>
                </div>` : ''}
                <h5 class="batch-section-label">${batchBuilderState.mode === 'bottle' ? 'INGREDIENTS (PER BOTTLE)' : 'INGREDIENTS (RATIO)'}</h5>
                <div id="batch-ingredients-list"></div>
                <button id="batch-add-ing-btn" class="builder-add-ing">＋ INGREDIENT</button>
                
                <div class="batch-per-drink-row" style="flex-direction: column; align-items: stretch; margin-top: 15px; border-top: 1px solid rgba(255,255,255,0.05); padding-top: 15px;">
                    <div style="display:flex; justify-content: space-between; margin-bottom: 12px; align-items: center;">
                        <span class="text-muted text-xs">${batchBuilderState.mode === 'bottle' ? 'BATCH TOTAL:' : 'INGREDIENTS TOTAL:'}</span>
                        <span id="batch-auto-sum" class="text-muted text-xs" style="font-size: 0.9rem;">0 ml</span>
                    </div>
                    <div style="display:flex; justify-content: space-between; align-items: center;">
                        <span class="batch-per-drink-label text-gold" style="font-size: 0.75rem; letter-spacing: 1.5px;">POUR:</span>
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <button class="batch-stepper-btn" id="batch-per-drink-minus">−5</button>
                            <input type="number" id="batch-per-drink-input" class="batch-per-drink-input" value="${batchBuilderState.perDrink}">
                            <button class="batch-stepper-btn" id="batch-per-drink-plus">+5</button>
                            <span class="batch-per-drink-suffix">ml</span>
                        </div>
                    </div>
                    <div id="batch-drinks-readout" class="batch-drinks-readout"></div>
                </div>

                <div class="batch-form-actions" style="margin-top: 20px;">
                    <button id="batch-cancel-btn" class="batch-cancel">CANCEL</button>
                    <button id="batch-create-btn" class="batch-confirm">CREATE BATCH</button>
                </div>
            </div>
        `;

        container.querySelectorAll('.batch-type-pill').forEach(pill => {
            pill.addEventListener('click', () => {
                triggerHaptic('light');
                const newType = pill.getAttribute('data-type');
                if (newType === batchBuilderState.type) return;

                // Return current batch ingredients to MAIN so the sweep can re-pick them under the new rules
                const mainSec = builderState.sections.find(s => s.name === 'MAIN');
                if (mainSec) {
                    batchBuilderState.ingredients.forEach(ing => {
                        if (ing.name && ing.name.trim()) mainSec.ingredients.push(ing);
                    });
                }
                batchBuilderState.ingredients = [];
                batchBuilderState.type = newType;
                batchBuilderState.customType = newType;

                sweepIntoBatch(newType);

                renderBuilder();
                renderBatchForm();
            });
        });

        // Mode toggle — converts the numbers so you never retype them
        container.querySelectorAll('.batch-mode-pill').forEach(pill => {
            pill.addEventListener('click', () => {
                const newMode = pill.getAttribute('data-mode');
                if (newMode === batchBuilderState.mode) return;
                triggerHaptic('light');
                const sum = batchBuilderState.ingredients
                    .filter(i => !isDashCat(i.cat) && !isTopped(i))
                    .reduce((s, i) => s + (i.amount || 0), 0);
                const bottle = batchBuilderState.bottleML || BATCH_BOTTLE_ML;
                if (sum > 0) {
                    // drink -> bottle: scale the ratio up to fill the bottle
                    // bottle -> drink: scale back down to the pour size (or keep ratio if no pour)
                    const f = (newMode === 'bottle')
                        ? (bottle / sum)
                        : ((batchBuilderState.perDrink > 0 ? batchBuilderState.perDrink : sum) / sum);
                    batchBuilderState.ingredients.forEach(i => {
                        if (!isDashCat(i.cat) && !isTopped(i)) i.amount = Math.round((i.amount || 0) * f);
                    });
                }
                batchBuilderState.mode = newMode;
                renderBatchForm();
            });
        });

        const bottleInput = document.getElementById('batch-bottle-input');
        if (bottleInput) bottleInput.addEventListener('input', e => {
            batchBuilderState.bottleML = parseFloat(e.target.value) || BATCH_BOTTLE_ML;
            updateBatchYieldDisplay();
        });

        const nameInput = container.querySelector('.batch-name-input');
        if (nameInput) nameInput.addEventListener('input', e => {
            batchBuilderState.type = 'Custom';
            batchBuilderState.customType = e.target.value;
            container.querySelectorAll('.batch-type-pill').forEach(p => p.classList.remove('active'));
        });
        
        renderBatchIngredients();
        
        document.getElementById('batch-add-ing-btn').addEventListener('click', () => {
            triggerHaptic('light');
            let defaultCat = 'amber-glow';
            if (BATCH_CONFIG[batchBuilderState.type]) defaultCat = BATCH_CONFIG[batchBuilderState.type].allowedCategories[0];
            else if (batchBuilderState.type === 'Mocktail') defaultCat = 'juice-glow';
            let defName = defaultCat === 'coffee-dark' ? 'Espresso' : '';
            batchBuilderState.ingredients.push({ amount: 0, name: defName, cat: defaultCat });
            renderBatchIngredients();
        });

        document.getElementById('batch-per-drink-input').addEventListener('input', e => {
            batchBuilderState.perDrink = parseFloat(e.target.value) || 0;
        });
        document.getElementById('batch-per-drink-minus').addEventListener('click', () => {
            triggerHaptic('light');
            batchBuilderState.perDrink = Math.max(0, (batchBuilderState.perDrink || 0) - 5);
            document.getElementById('batch-per-drink-input').value = batchBuilderState.perDrink;
        });
        document.getElementById('batch-per-drink-plus').addEventListener('click', () => {
            triggerHaptic('light');
            batchBuilderState.perDrink = (batchBuilderState.perDrink || 0) + 5;
            document.getElementById('batch-per-drink-input').value = batchBuilderState.perDrink;
        });
        document.getElementById('batch-cancel-btn').addEventListener('click', () => { triggerHaptic('light'); closeBatchBuilder(); });
        document.getElementById('batch-create-btn').addEventListener('click', () => { triggerHaptic('heavy'); confirmBatchBuilder(); });
        
        updateBatchYieldDisplay();
    }

    function renderBatchIngredients() {
        const list = document.getElementById('batch-ingredients-list');
        if (!list || !batchBuilderState) return;
        list.innerHTML = '';
        batchBuilderState.ingredients.forEach((ing, idx) => {
            const row = document.createElement('div');
            row.className = 'builder-row';
            
            let amountHtml = '', asMlCap = '';
            if (isDashCat(ing.cat)) {
                const u = ing.unit || 'dash';
                const countInput = u === 'top' ? ''
                    : u === 'clarify'
                        ? `<input type="number" class="builder-row-amount" value="${ing.amount || ''}" placeholder="0">`
                        : `<span class="static-step"><button class="ss-btn" data-d="-1">−</button><span class="ss-n">${ing.amount || 0}</span><button class="ss-btn" data-d="1">+</button></span>`;
                amountHtml = `
                    <div style="display:flex; align-items:center; gap:4px; margin-right:4px;">
                       ${countInput}
                       <button class="unit-pill" data-unit="${u}">${u}</button>
                    </div>
                `;
            } else if (isTopCat(ing.cat)) {
                const mu = ing.unit || 'top';
                asMlCap = mu === '%'
                    ? `${mlFromPct(ing.name, parseFloat(ing.amount) || 0, ing.cat)}` : '';
                amountHtml = `
                    <div style="display:flex; align-items:center; gap:4px; margin-right:4px;">
                       ${mu !== 'top' ? `<input type="number" class="builder-row-amount" value="${ing.amount || ''}" placeholder="0">` : ''}
                       <button class="unit-pill mixer-unit ${ing.cat}" data-unit="${mu}">${mu}</button>
                    </div>
                `;
            } else {
                const pu = ing.unit === '%' ? '%' : 'ml';
                asMlCap = pu === '%'
                    ? `${mlFromPct(ing.name, parseFloat(ing.amount) || 0, ing.cat)}` : '';
                amountHtml = `
                    <div style="display:flex; align-items:center; gap:4px; margin-right:4px;">
                       <input type="number" class="builder-row-amount" value="${ing.amount || ''}" placeholder="0">
                       <button class="unit-pill mixer-unit plain ${ing.cat}" data-unit="${pu}">${pu}</button>
                    </div>
                `;
            }
            
            row.innerHTML = `
                ${amountHtml}
                <input type="text" class="builder-row-name" autocomplete="off" value="${(ing.name || '').replace(/"/g, '&quot;')}" placeholder="Ingredient">
                <button class="builder-row-cat ${ing.cat}">${catLabels[ing.cat] || 'SPIRIT'}${CAT_CARET}</button>
                <button class="builder-row-remove">×</button>
                ${asMlCap ? `<button class="mixer-ml">${shareCaption(ing.name, parseFloat(ing.amount) || 0, ing.cat)}</button>` : ''}
            `;
            
            if (isDashCat(ing.cat)) {
                const clarInput2 = row.querySelector('.builder-row-amount');
                if (clarInput2) clarInput2.addEventListener('input', e => {
                    batchBuilderState.ingredients[idx].amount = parseFloat(e.target.value) || 0;
                    updateBatchYieldDisplay();
                });
                row.querySelectorAll('.ss-btn').forEach(b => {
                    b.addEventListener('click', (e) => {
                        e.preventDefault();
                        triggerHaptic('light');
                        const d = parseInt(b.getAttribute('data-d'));
                        const t = batchBuilderState.ingredients[idx];
                        t.amount = Math.max(0, (parseFloat(t.amount) || 0) + d);
                        const n = row.querySelector('.ss-n');
                        if (n) n.innerText = t.amount;
                    });
                });
                const unitPill = row.querySelector('.unit-pill');
                if (unitPill) {
                    unitPill.addEventListener('click', (e) => {
                        triggerHaptic('light');
                        let currIdx = STATIC_UNITS.indexOf(e.target.dataset.unit || 'dash');
                        const nextUnit = STATIC_UNITS[(currIdx + 1) % STATIC_UNITS.length];
                        const t = batchBuilderState.ingredients[idx];
                        t.unit = nextUnit;
                        if (nextUnit === 'top') t.amount = 1;
                        else if (nextUnit === 'squeeze') t.amount = t.amount || 1;
                        else if (!t.amount) t.amount = 1;
                        renderBatchIngredients();
                    });
                }
            } else {
                const amtEl = row.querySelector('.builder-row-amount');
                if (amtEl) amtEl.addEventListener('input', e => {
                    const t = batchBuilderState.ingredients[idx];
                    t.amount = parseFloat(e.target.value) || 0;
                    refreshShareCaption(row, t);
                    updateBatchYieldDisplay();
                });
            }
            {
                const cap = row.querySelector('.mixer-ml');
                if (cap) cap.addEventListener('click', () => {
                    const t = batchBuilderState.ingredients[idx];
                    triggerHaptic('light');
                    openBottlePicker(t.name, t.cat, () => { renderBatchIngredients(); updateBatchYieldDisplay(); });
                });
                const mixPill = row.querySelector('.mixer-unit');
                if (mixPill) mixPill.addEventListener('click', () => {
                    triggerHaptic('light');
                    const t = batchBuilderState.ingredients[idx];
                    const units = isTopCat(t.cat) ? MIXER_UNITS : PLAIN_UNITS;
                    const i = units.indexOf(t.unit || units[0]);
                    t.unit = units[(i + 1) % units.length];
                    if (t.unit === 'top') t.amount = 1;
                    else if (t.unit === '%') t.amount = 50;
                    else if (!t.amount || t.amount <= 100) t.amount = mlFromPct(t.name, t.amount || 100, t.cat);
                    renderBatchIngredients();
                    updateBatchYieldDisplay();
                });
            }
            
            attachIngredientSuggestions(row.querySelector('.builder-row-name'), (picked, cat) => {
                batchBuilderState.ingredients[idx].name = picked;
                if (cat) batchBuilderState.ingredients[idx].cat = cat;
                renderBatchIngredients();
            }, () => batchBuilderState.ingredients[idx].cat);
            row.querySelector('.builder-row-name').addEventListener('input', e => {
                const val = e.target.value;
                batchBuilderState.ingredients[idx].name = val;
                refreshShareCaption(row, batchBuilderState.ingredients[idx]);
                if (!val.trim()) return;
                // The batch builder never applied a category — a known ingredient
                // like Yuzu came in as SPIRIT even though the shelf says LIQUEUR.
                const current = batchBuilderState.ingredients[idx].cat;
                let detected = null, shelfHit = false;
                if (typeof shelfData !== 'undefined') {
                    const m = Object.keys(shelfData).find(k => k.toLowerCase() === val.toLowerCase().trim());
                    if (m) { detected = shelfData[m].category; shelfHit = true; }
                }
                if (!shelfHit) detected = categorizeIngredient(val);
                if (detected && detected !== current && (shelfHit || current === 'amber-glow')) {
                    // respect the bucket's allowed categories
                    let allowed = null;
                    if (BATCH_CONFIG[batchBuilderState.type]) allowed = BATCH_CONFIG[batchBuilderState.type].allowedCategories;
                    else if (batchBuilderState.type === 'Mocktail') allowed = ['juice-glow', 'puree-mango', 'magenta-glow', 'mixer-fizz'];
                    if (!allowed || allowed.includes(detected)) {
                        batchBuilderState.ingredients[idx].cat = detected;
                        const btn = row.querySelector('.builder-row-cat');
                        btn.className = `builder-row-cat ${detected}`;
                        btn.innerHTML = (catLabels[detected] || 'SPIRIT') + CAT_CARET;
                    }
                }
            });
            row.querySelector('.builder-row-cat').addEventListener('click', (ev) => {
                triggerHaptic('light');
                
                let cats = ['amber-glow', 'neon-cyan', 'juice-glow', 'mixer-fizz', 'puree-mango', 'magenta-glow', 'coffee-dark', 'bitters-rust', 'tincture-herb', 'egg-silk', 'static-ruby'];
                if (BATCH_CONFIG[batchBuilderState.type]) {
                    cats = BATCH_CONFIG[batchBuilderState.type].allowedCategories;
                } else if (batchBuilderState.type === 'Mocktail') {
                    cats = ['juice-glow', 'puree-mango', 'magenta-glow', 'mixer-fizz'];
                }

                if (cats.length === 1) {
                    row.classList.remove('bouncer-reject-pulse');
                    void row.offsetWidth; 
                    row.classList.add('bouncer-reject-pulse');
                    triggerHaptic('heavy');
                    const catName = catLabels[cats[0]] || (cats[0] === 'coffee-dark' ? 'ESPRESSO' : 'this category');
                    openAlertModal({ title: 'THE BOUNCER', message: `This bucket is strictly locked to ${catName}.` });
                    return; 
                }

                const current = batchBuilderState.ingredients[idx].cat;
                let curIdx = cats.indexOf(current);
                if (curIdx === -1) curIdx = 0;

                const applyCat = (next) => {
                    batchBuilderState.ingredients[idx].cat = next;
                    if (isDashCat(next) || isDashCat(current)) {
                        renderBatchIngredients();
                    } else {
                        const btn = row.querySelector('.builder-row-cat');
                        btn.className = `builder-row-cat ${next}`;
                        btn.innerHTML = catLabels[next] + CAT_CARET;
                    }
                };
                if (ev.target.closest('.cat-caret')) { pickCategory(cats, current, applyCat); return; }
                applyCat(cats[(curIdx + 1) % cats.length]);
            });
            row.querySelector('.builder-row-remove').addEventListener('click', () => {
                triggerHaptic('light');
                const removed = batchBuilderState.ingredients.splice(idx, 1)[0];
                
                const mainSec = builderState.sections.find(s => s.name === 'MAIN');
                if (mainSec && removed.name.trim() !== '') {
                    mainSec.ingredients.push(removed);
                    renderBuilder();
                }

                if (batchBuilderState.ingredients.length === 0) {
                    let defCat = 'amber-glow';
                    if (BATCH_CONFIG[batchBuilderState.type]) defCat = BATCH_CONFIG[batchBuilderState.type].allowedCategories[0];
                    batchBuilderState.ingredients.push({ amount: 0, name: '', cat: defCat });
                }
                renderBatchIngredients();
                updateBatchYieldDisplay();
            });
            list.appendChild(row);
        });
    }

    function updateBatchYieldDisplay() {
        const autoSum = document.getElementById('batch-auto-sum');
        if (!autoSum || !batchBuilderState) return;
        const total = batchBuilderState.ingredients.filter(i => !isDashCat(i.cat) && !isTopped(i)).reduce((s, i) => s + (i.amount || 0), 0);
        autoSum.innerText = `${total.toFixed(1).replace(/\.0$/, '')} ml`;
        const readout = document.getElementById('batch-drinks-readout');
        if (readout) {
            const pour = batchBuilderState.perDrink;
            if (batchBuilderState.mode === 'bottle' && total > 0 && pour > 0) {
                const drinks = Math.floor(total / pour);
                const bottle = batchBuilderState.bottleML || BATCH_BOTTLE_ML;
                const off = Math.abs(total - bottle);
                readout.innerHTML = `${drinks} drinks per bottle` +
                    (off > 5 ? ` <span class="bdr-warn">· total is ${total > bottle ? 'over' : 'under'} ${bottle}ml by ${Math.round(off)}ml</span>` : '');
            } else {
                readout.innerText = '';
            }
        }
    }

    const addBatchBtn = document.getElementById('add-batch-btn');
    if (addBatchBtn) {
        addBatchBtn.addEventListener('click', () => {
            triggerHaptic('light');
            if (batchBuilderState) { closeBatchBuilder(); return; }
            // Offer anything you could already pour from — this spec's own batch
            // sections first, then standalone batches — before building a new one.
            const inSpec = builderState.sections
                .filter(s => s.name !== 'MAIN' && isBatchSection(s.name))
                .map(s => ({ label: s.name, value: '__sec__' + s.name }));
            const shared = Object.keys(recipeVault || {}).filter(isStandaloneName);
            if (shared.length || inSpec.length) {
                const opts = [...inSpec, ...shared.map(n => ({ label: standaloneLabel(n), value: n }))];
                opts.push({ label: '＋ Build a new batch…', value: '__new__' });
                openSelectModal('ADD BATCH', opts, (val, label) => {
                    if (val === '__new__') { openBatchBuilder(); return; }
                    // Reference it from MAIN with a pour amount
                    setTimeout(() => {
                        openSelectModal(`POUR OF ${label.toUpperCase()}`, [
                            { label: '30 ml', value: 30 }, { label: '40 ml', value: 40 },
                            { label: '50 ml', value: 50 }, { label: '60 ml', value: 60 },
                            { label: '70 ml', value: 70 }
                        ], (ml) => addBatchRef(val, parseFloat(ml)), {
                            placeholder: 'Custom pour in ml…',
                            btnLabel: 'ADD',
                            onSubmit: (v) => { const ml = parseFloat(v); if (ml > 0) addBatchRef(val, ml); }
                        });
                    }, 350);
                });
            } else {
                openBatchBuilder();
            }
        });
    }

    // A pour from one of this spec's own batch sections — the section holds the
    // recipe, MAIN just says how much of it goes in the glass.
    function addBatchRef(val, ml) {
        if (String(val).startsWith('__sec__')) {
            const secName = String(val).slice(7);
            const mainSec = builderState.sections.find(s => s.name === 'MAIN');
            if (!mainSec) return;
            const existing = mainSec.ingredients.find(i => (i.name || '').toLowerCase() === secName.toLowerCase());
            if (existing) existing.amount = ml;
            else mainSec.ingredients.push({ amount: ml, name: secName, cat: 'amber-glow' });
            renderBuilder();
            return;
        }
        addSharedBatchRef(val, ml);
    }

    // Adds a MAIN row pointing at a standalone batch (the recipe stays in one place)
    function addSharedBatchRef(fullName, ml) {
        const mainSec = builderState.sections.find(s => s.name === 'MAIN');
        if (!mainSec) return;
        const label = standaloneLabel(fullName);
        const existing = mainSec.ingredients.find(i => (i.name || '').toLowerCase() === label.toLowerCase());
        const ings = recipeVault[fullName] || [];
        const juicey = ings.some(i => ['juice-glow', 'puree-mango'].includes(i.color));
        const cat = juicey ? 'juice-glow' : 'amber-glow';
        if (existing) { existing.amount = ml; existing.cat = cat; }
        else mainSec.ingredients.push({ amount: ml, name: label, cat, sharedBatch: fullName });
        renderBuilder();
    }

    renderBuilder();

    // --- THE SHELF ---
    const SHELF_KEY = 'codex_shelf_v1';
    let shelfAddState = null;
    const shelfCatLabels = { 'amber-glow': 'SPIRIT', 'neon-cyan': 'LIQUEUR', 'juice-glow': 'JUICE', 'magenta-glow': 'SYRUP', 'coffee-dark': 'ESPRESSO', 'puree-mango': 'PUREE', 'soda-fizz': 'MIXER', 'mixer-fizz': 'MIXER', 'bitters-rust': 'BITTERS', 'tincture-herb': 'TINCTURE', 'egg-silk': 'EGG', 'static-ruby': 'OTHER' };
    const shelfDefaultAbvs = { 'amber-glow': 40, 'neon-cyan': 20, 'juice-glow': 0, 'magenta-glow': 0, 'coffee-dark': 0, 'puree-mango': 0, 'soda-fizz': 0, 'mixer-fizz': 0, 'bitters-rust': 44, 'tincture-herb': 40, 'egg-silk': 0, 'static-ruby': 0 };

    function loadShelf() {
        try {
            const raw = localStorage.getItem(SHELF_KEY);
            shelfData = raw ? JSON.parse(raw) : {};
        } catch { shelfData = {}; }
    }

    function saveShelf() {
        try { localStorage.setItem(SHELF_KEY, JSON.stringify(shelfData)); } catch {}
        refreshShelfDatalist();
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }

    // Custom suggestion pills under an ingredient field — matches ANYWHERE in the
    // name (not just prefix), recency-first, and stays quiet until you type.
    // Picking one also applies that ingredient's stored category.
    function attachIngredientSuggestions(input, onPick, getCat) {
        if (!input) return;
        const rowEl = document.createElement('div');
        rowEl.className = 'ing-sugg-row hidden';
        input.parentNode.insertBefore(rowEl, input.nextSibling);

        const hide = () => { rowEl.classList.add('hidden'); rowEl.innerHTML = ''; };

        const render = () => {
            const q = (input.value || '').toLowerCase().trim();
            const names = Object.keys(shelfData || {});
            const cat = getCat ? getCat() : null;
            let hits;
            if (!q) {
                // Nothing typed: on a short-list category, show the list itself.
                const preset = CAT_PRESETS[cat];
                if (!preset) { hide(); return; }
                const mine = names.filter(n => shelfData[n].category === cat);
                hits = [...new Set([...preset, ...mine])].slice(0, 6);
            } else {
                hits = names
                    .filter(n => n.toLowerCase().includes(q) && n.toLowerCase() !== q)
                    .sort((a, b) => {
                        const ap = a.toLowerCase().startsWith(q) ? 0 : 1;
                        const bp = b.toLowerCase().startsWith(q) ? 0 : 1;
                        return ap - bp || a.localeCompare(b);
                    });
                const preset = (CAT_PRESETS[cat] || []).filter(n => n.toLowerCase().includes(q) && n.toLowerCase() !== q);
                hits = [...new Set([...preset, ...hits])].slice(0, 6);
            }
            if (!hits.length) { hide(); return; }
            rowEl.innerHTML = '';
            hits.forEach(n => {
                const known = shelfData[n] && shelfData[n].category;
                const pill = document.createElement('button');
                pill.type = 'button';
                pill.className = `ing-sugg ${known || categorizeIngredient(n)}`;
                pill.innerText = n;
                pill.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    triggerHaptic('light');
                    input.value = n;
                    hide();
                    onPick(n, known || categorizeIngredient(n));
                });
                rowEl.appendChild(pill);
            });
            rowEl.classList.remove('hidden');
        };

        input.addEventListener('input', render);
        input.addEventListener('focus', render);
        input.addEventListener('blur', () => setTimeout(hide, 180));   // let the tap land first
    }

    function refreshShelfDatalist() {
        let dl = document.getElementById('shelf-suggestions');
        if (!dl) {
            dl = document.createElement('datalist');
            dl.id = 'shelf-suggestions';
            document.body.appendChild(dl);
        }
        dl.innerHTML = '';
        Object.keys(shelfData)
            .sort((a, b) => a.localeCompare(b))
            .forEach(name => {
                const opt = document.createElement('option');
                opt.value = name;
                dl.appendChild(opt);
            });
    }

    window.autoSeedShelf = function() {
        // Build the set of REAL section names from the vault rather than guessing
        // patterns — "Clarified Batch" slipped past the old regex and landed on
        // the shelf as if it were a bottle you could buy.
        const sectionNames = new Set();
        Object.keys(recipeVault || {}).forEach(k => {
            const i = k.indexOf(' — ');
            if (i > -1) sectionNames.add(k.slice(i + 3).toLowerCase().trim());
        });
        const isBatchRef = (name) => {
            const low = (name || '').toLowerCase().trim();
            return sectionNames.has(low) || /\bbatch$/.test(low) || /^mocktail$/.test(low) || /^18\+$/.test(low);
        };
        let changed = false;
        Object.keys(recipeVault || {}).forEach(cocktailName => {
            (recipeVault[cocktailName] || []).forEach(ing => {
                if (!ing.name || isBatchRef(ing.name)) return;
                if (!shelfData[ing.name]) {
                    shelfData[ing.name] = {
                        category: ing.color || 'amber-glow',
                        abv: shelfDefaultAbvs[ing.color] ?? 0,
                        // Filled in from the category, not from the bottle. Anything
                        // that reads a strength off this needs to know the difference.
                        abvAuto: true,
                        inStock: true
                    };
                    changed = true;
                }
            });
        });
        // Clean out anything a previous version seeded that is actually a batch
        Object.keys(shelfData).forEach(n => {
            if (isBatchRef(n)) { delete shelfData[n]; changed = true; }
        });
        if (changed) saveShelf();
    };

    const shelfCats = ['amber-glow', 'neon-cyan', 'juice-glow', 'mixer-fizz', 'puree-mango', 'magenta-glow', 'coffee-dark', 'bitters-rust', 'tincture-herb', 'egg-silk', 'static-ruby'];

    function toggleShelfAddForm() {
        const form = document.getElementById('shelf-add-form');
        if (!form) return;
        if (shelfAddState) {
            shelfAddState = null;
            form.classList.add('hidden');
            form.innerHTML = '';
            return;
        }
        shelfAddState = { name: '', cat: 'amber-glow', abv: 40 };
        form.classList.remove('hidden');
        form.innerHTML = `
            <div class="shelf-add-form-inner">
                <input type="text" class="shelf-add-name premium-text-input" placeholder="Ingredient name">
                <div class="shelf-add-controls">
                    <button class="shelf-add-cat amber-glow">SPIRIT</button>
                    <input type="number" class="shelf-add-abv" value="40" min="0" max="100">
                    <span class="shelf-add-abv-suffix">%</span>
                </div>
                <div class="shelf-add-actions">
                    <button class="shelf-add-cancel">CANCEL</button>
                    <button class="shelf-add-save">SAVE</button>
                </div>
            </div>`;
        form.querySelector('.shelf-add-name').addEventListener('input', e => { shelfAddState.name = e.target.value; });
        form.querySelector('.shelf-add-cat').addEventListener('click', () => {
            triggerHaptic('light');
            shelfAddState.cat = shelfCats[(shelfCats.indexOf(shelfAddState.cat) + 1) % shelfCats.length];
            const btn = form.querySelector('.shelf-add-cat');
            btn.className = `shelf-add-cat ${shelfAddState.cat}`;
            btn.innerText = shelfCatLabels[shelfAddState.cat];
            shelfAddState.abv = shelfDefaultAbvs[shelfAddState.cat] || 0;
            form.querySelector('.shelf-add-abv').value = shelfAddState.abv;
        });
        form.querySelector('.shelf-add-abv').addEventListener('input', e => { shelfAddState.abv = parseFloat(e.target.value) || 0; });
        form.querySelector('.shelf-add-cancel').addEventListener('click', () => { triggerHaptic('light'); toggleShelfAddForm(); });
        form.querySelector('.shelf-add-save').addEventListener('click', () => {
            triggerHaptic('heavy');
            const name = capitalize(shelfAddState.name.trim());
            if (!name) return openAlertModal({ title: 'NAME REQUIRED', message: 'Give the ingredient a name.' });
            if (shelfData[name]) return openAlertModal({ title: 'ALREADY ON SHELF', message: `"${name}" is already there.` });
            shelfData[name] = { category: shelfAddState.cat, abv: shelfAddState.abv, inStock: true };
            saveShelf();
            toggleShelfAddForm();
            renderShelf();
        });
    }

    // Twenty strengths typed one at a time on a phone is how a shelf stays wrong.
    // Paste a list instead: one "name 40" per line, in any order, and anything
    // that matches a bottle you already have gets set and marked as checked.
    function openPasteStrengths() {
        const sheet = document.getElementById('paste-abv-sheet');
        if (!sheet) return;
        sheet.querySelector('.paste-abv-in').value = '';
        sheet.querySelector('.paste-abv-out').innerText = '';
        sheet.classList.remove('hidden');
        setTimeout(() => sheet.querySelector('.paste-abv-in').focus(), 80);
    }

    function applyPastedStrengths(text) {
        const names = Object.keys(shelfData || {});
        const hit = [], miss = [];
        String(text || '').split('\n').forEach(line => {
            const m = line.match(/^\s*(.+?)[\s,;:\t]+(\d{1,2}(?:[.,]\d)?)\s*%?\s*$/);
            if (!m) { if (line.trim()) miss.push(line.trim()); return; }
            const want = m[1].replace(/[%,]/g, '').trim().toLowerCase();
            const pct = parseFloat(m[2].replace(',', '.'));
            if (!(pct >= 0) || pct > 100) { miss.push(line.trim()); return; }
            const found = names.find(n => n.toLowerCase() === want)
                       || names.find(n => n.toLowerCase().replace(/\s+/g, '') === want.replace(/\s+/g, ''));
            if (!found) { miss.push(m[1].trim()); return; }
            shelfData[found].abv = pct;
            shelfData[found].abvAuto = false;
            hit.push(`${found} ${pct}%`);
        });
        if (hit.length) saveShelf();
        return { hit, miss };
    }

    // The chips key off the name, so they appear as soon as there is one.
    document.getElementById('builder-name')?.addEventListener('input', () => {
        if (typeof renderBuilderType === 'function') renderBuilderType();
        if (typeof renderBuilderMethod === 'function') renderBuilderMethod();
    });

    (function wirePasteStrengths() {
        const sheet = document.getElementById('paste-abv-sheet');
        if (!sheet) return;
        const close = () => sheet.classList.add('hidden');
        sheet.querySelector('.paste-abv-cancel').addEventListener('click', () => { triggerHaptic('light'); close(); });
        sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });
        sheet.querySelector('.paste-abv-apply').addEventListener('click', () => {
            const { hit, miss } = applyPastedStrengths(sheet.querySelector('.paste-abv-in').value);
            triggerHaptic(hit.length ? 'heavy' : 'light');
            const out = sheet.querySelector('.paste-abv-out');
            out.innerHTML = (hit.length ? `<b>Set ${hit.length}</b><span>${hit.join(' \u00b7 ')}</span>` : '<b>Nothing matched</b>')
                + (miss.length ? `<i>No bottle called: ${miss.join(', ')}</i>` : '');
            if (hit.length) { renderShelf(); }
        });
    })();

    // 'all', 'out', 'unchecked', or a category key. The rows were already
    // sorted by category and then by name — what was missing was any sign of
    // that, so the whole thing read as one undifferentiated scroll.
    let shelfFilter = 'all';
    window.renderShelf = function() {
        const list = document.getElementById('shelf-list');
        if (!list) return;
        list.innerHTML = '';
        const catOrder = { 'amber-glow': 1, 'neon-cyan': 2, 'juice-glow': 3, 'magenta-glow': 4, 'coffee-dark': 5, 'puree-mango': 6, 'soda-fizz': 7, 'mixer-fizz': 7, 'bitters-rust': 8, 'tincture-herb': 9, 'egg-silk': 10, 'static-ruby': 11 };
        const entries = Object.entries(shelfData).sort((a, b) => {
            const oa = catOrder[a[1].category] || 20, ob = catOrder[b[1].category] || 20;
            return oa !== ob ? oa - ob : a[0].localeCompare(b[0]);
        });
        if (!entries.length) {
            list.innerHTML = '<p class="text-muted text-sm" style="margin-top:16px; padding:8px;">No ingredients yet. Add one above, or save a cocktail to auto-seed.</p>';
            return;
        }
        // Anything still carrying the strength its category guessed at. Those
        // numbers feed every ABV the app works out, so they are worth a sweep.
        const unchecked = entries.filter(([, d]) => d.abvAuto && (shelfDefaultAbvs[d.category] || 0) > 0);
        const outOfStock = entries.filter(([, d]) => d.inStock === false);

        const chips = [{ key: 'all', label: 'ALL', n: entries.length }];
        const seenCats = [];
        entries.forEach(([, d]) => { const k = catKey(d.category); if (!seenCats.includes(k)) seenCats.push(k); });
        seenCats.forEach(c => chips.push({
            key: c, label: shelfCatLabels[c] || 'OTHER', cat: c,
            n: entries.filter(([, d]) => catKey(d.category) === c).length }));
        if (outOfStock.length) chips.push({ key: 'out', label: 'OUT', n: outOfStock.length });
        if (unchecked.length) chips.push({ key: 'unchecked', label: 'UNCHECKED', n: unchecked.length });
        if (!chips.some(ch => ch.key === shelfFilter)) shelfFilter = 'all';

        const chipRow = document.createElement('div');
        chipRow.className = 'shelf-chips';
        chips.forEach(ch => {
            const b = document.createElement('button');
            b.className = 'shelf-chip' + (ch.cat ? ' ' + ch.cat : '') + (shelfFilter === ch.key ? ' on' : '');
            b.innerHTML = `${ch.label}<i>${ch.n}</i>`;
            b.addEventListener('click', () => {
                triggerHaptic('light');
                shelfFilter = ch.key;
                renderShelf();
            });
            chipRow.appendChild(b);
        });
        list.appendChild(chipRow);

        if (shelfFilter === 'unchecked') {
            const note = document.createElement('div');
            note.className = 'shelf-filter-note';
            note.innerText = 'These are on the category default, not the bottle. \u2713 accepts the figure as right.';
            list.appendChild(note);
        }

        const paste = document.createElement('button');
        paste.className = 'shelf-paste';
        paste.innerText = 'PASTE A LIST OF STRENGTHS';
        paste.addEventListener('click', () => { triggerHaptic('light'); openPasteStrengths(); });
        list.appendChild(paste);

        // Entries made before a category existed keep the old one forever.
        // Only ones that still look untouched are offered; anything you set
        // yourself is left alone, and nothing changes until you say so.
        const stale = entries.filter(([name, d]) => {
            if (!d.abvAuto) return false;
            const want = categorizeIngredient(name);
            return want && want !== d.category;
        }).map(([name, d]) => ({ name, from: d.category, to: categorizeIngredient(name) }));
        if (stale.length) {
            const tidy = document.createElement('button');
            tidy.className = 'shelf-tidy';
            tidy.innerText = `TIDY ${stale.length} CATEGOR${stale.length === 1 ? 'Y' : 'IES'}`;
            tidy.addEventListener('click', () => {
                triggerHaptic('light');
                openConfirmModal({
                    title: 'TIDY CATEGORIES',
                    message: stale.map(x => `${x.name}: ${shelfCatLabels[x.from] || 'OTHER'} \u2192 ${shelfCatLabels[x.to] || 'OTHER'}`).join('\n'),
                    confirmLabel: `CHANGE ${stale.length}`,
                    onConfirm: () => {
                        stale.forEach(x => {
                            shelfData[x.name].category = x.to;
                            if (shelfData[x.name].abvAuto) shelfData[x.name].abv = shelfDefaultAbvs[x.to] || 0;
                        });
                        saveShelf();
                        renderShelf();
                        showToast(`Retagged ${stale.length}`);
                    }
                });
            });
            list.appendChild(tidy);
        }

        const shown = shelfFilter === 'all' ? entries
            : shelfFilter === 'out' ? outOfStock
            : shelfFilter === 'unchecked' ? unchecked
            : entries.filter(([, d]) => catKey(d.category) === shelfFilter);

        if (!shown.length) {
            const empty = document.createElement('p');
            empty.className = 'text-muted text-sm';
            empty.style.cssText = 'margin-top:16px; padding:8px;';
            empty.innerText = 'Nothing here.';
            list.appendChild(empty);
            return;
        }

        // A header per category block, pinned while you scroll it, so the
        // ordering that was always there is something you can see and steer by.
        let lastCat = null;
        shown.forEach(([name, data]) => {
            if (catKey(data.category) !== lastCat) {
                lastCat = catKey(data.category);
                const h = document.createElement('div');
                h.className = `shelf-cat-head ${lastCat}`;
                const n = shown.filter(([, d]) => catKey(d.category) === lastCat).length;
                h.innerHTML = `<span>${shelfCatLabels[lastCat] || 'OTHER'}</span><i>${n}</i>`;
                list.appendChild(h);
            }
            const row = document.createElement('div');
            row.className = `shelf-row ${data.category}${data.inStock === false ? ' shelf-row-oos' : ''}`;
            const bottle = getIngBottleSize(name);
            row.innerHTML = `
                <button class="shelf-stock-btn ${data.inStock === false ? 'oos' : 'in-stock'}" aria-label="Toggle stock for ${name}">${data.inStock === false ? '○' : '●'}</button>
                <span class="shelf-ing-name">${name}</span>
                <button class="row-more" aria-label="Actions for ${name}">⋯</button>
                <span class="shelf-controls">
                    <button class="shelf-cat-btn ${data.category}" aria-label="Category for ${name}">${shelfCatLabels[data.category] || 'SPIRIT'}</button>
                    <input type="number" class="shelf-abv-input${(data.abvAuto && (shelfDefaultAbvs[data.category] || 0) > 0) ? ' auto' : ''}" value="${data.abv || 0}" min="0" max="100" aria-label="ABV for ${name}">
                    <span class="shelf-abv-suffix">%</span>
                    ${shelfFilter === 'unchecked'
                        ? `<button class="shelf-confirm" aria-label="Confirm ${data.abv || 0}% for ${name}">\u2713</button>`
                        : `<button class="shelf-bottle-btn" aria-label="Bottle size for ${name}">${bottle}ml</button>`}
                </span>`;
            // One tap to say the guess is right — the job you do once, with the
            // bottles in front of you, rather than one at a time mid-service.
            row.querySelector('.shelf-confirm')?.addEventListener('click', e => {
                e.stopPropagation(); triggerHaptic('medium');
                shelfData[name].abvAuto = false;
                saveShelf();
                renderShelf();
                showToast(`${name} confirmed at ${r1(shelfData[name].abv || 0)}%`);
            });
            row.querySelector('.shelf-stock-btn').addEventListener('click', e => {
                e.stopPropagation(); triggerHaptic('light');
                const nowIn = (shelfData[name].inStock === false);
                shelfData[name].inStock = nowIn;
                saveShelf();
                // Marking something out of stock puts it on the restock list
                if (!nowIn) {
                    if (!opsData.restock) opsData.restock = [];
                    const already = opsData.restock.some(t => !t.completed && (t.text || '').toLowerCase() === name.toLowerCase());
                    if (!already) {
                        opsData.restock.push({ text: name, completed: false, subtasks: [], loc: locFor(name) });
                        saveOps();
                        showToast(`"${name}" added to restock`);
                    }
                }
                const btn = e.target;
                btn.innerText = nowIn ? '●' : '○';
                btn.className = `shelf-stock-btn ${nowIn ? 'in-stock' : 'oos'}`;
                row.classList.toggle('shelf-row-oos', !nowIn);
            });
            const abvIn = row.querySelector('.shelf-abv-input');
            const abvSuffix = row.querySelector('.shelf-abv-suffix');
            let abvTimer = null, tickTimer = null;
            // Saving silently is what made this untrustworthy the first time.
            // The % turns into a tick for a moment, so you never have to wonder;
            // and a value we cannot use says so instead of doing nothing at all.
            const commitAbv = (e) => {
                const raw = String(e.target.value).trim();
                const v = parseFloat(raw);
                const ok = raw !== '' && v >= 0 && v <= 100;
                e.target.classList.toggle('bad', !ok);
                if (!ok) return;
                shelfData[name].abv = v;
                shelfData[name].abvAuto = false;
                e.target.classList.remove('auto');
                saveShelf();
                if (abvSuffix) {
                    abvSuffix.textContent = '\u2713';
                    abvSuffix.classList.add('saved');
                    clearTimeout(tickTimer);
                    tickTimer = setTimeout(() => {
                        abvSuffix.textContent = '%';
                        abvSuffix.classList.remove('saved');
                    }, 1100);
                }
            };
            abvIn.addEventListener('input', (e) => {
                clearTimeout(abvTimer);
                abvTimer = setTimeout(() => commitAbv(e), 350);
            });
            abvIn.addEventListener('change', commitAbv);
            abvIn.addEventListener('blur', commitAbv);
            row.querySelector('.shelf-cat-btn').addEventListener('click', e => {
                e.stopPropagation(); triggerHaptic('light');
                const cur = shelfData[name].category;
                const next = shelfCats[(shelfCats.indexOf(cur) + 1) % shelfCats.length];
                shelfData[name].category = next;
                saveShelf();
                // Update in place — a full re-render re-sorts and the row jumps
                // away mid-edit, so you end up chasing it down the list.
                const btn = e.target;
                btn.className = `shelf-cat-btn ${next}`;
                btn.innerText = shelfCatLabels[next] || 'SPIRIT';
                row.className = `shelf-row ${next}${shelfData[name].inStock === false ? ' shelf-row-oos' : ''}`;
            });
            // Where you fetch it from — set once, auto-fills the restock list after
            // Absent on the UNCHECKED sweep, where the ✓ takes its place.
            row.querySelector('.shelf-bottle-btn')?.addEventListener('click', e => {
                e.stopPropagation(); triggerHaptic('light');
                const btn = e.target;
                openNumberModal(`${name.toUpperCase()} BOTTLE`, getIngBottleSize(name), 'ml', (ml) => {
                    // any spec pouring a share of this bottle moves with it
                    setIngBottleSize(name, ml);
                    normalisePctRows();
                    btn.innerText = `${ml}ml`;   // in place, no jump
                    try { renderVault(); } catch {}
                });
            });
            const shelfActions = () => {
                triggerHaptic('medium');
                openSelectModal(name.toUpperCase(), [
                    { label: 'Rename / merge', value: 'rename' },
                    { label: 'Remove ingredient', value: 'remove' }
                ], (val) => {
                    if (val === 'rename') setTimeout(() => renameShelfIngredient(name), 350);
                    else setTimeout(() => confirmRemoveShelf(name), 350);
                });
            };

            const confirmRemoveShelf = (nm) => {
                openConfirmModal({
                    title: 'REMOVE INGREDIENT',
                    message: `Remove "${nm}" from the shelf?`,
                    confirmLabel: 'REMOVE',
                    danger: true,
                    onConfirm: () => {
                        const removed = shelfData[nm];
                        delete shelfData[nm];
                        saveShelf(); renderShelf();
                        showToast(`Removed "${nm}"`, () => {
                            shelfData[nm] = removed; saveShelf(); renderShelf();
                        });
                    }
                });
            };
            row.querySelector('.row-more').addEventListener('click', e => { e.stopPropagation(); shelfActions(); });

            // Tapping the row answers "what do I lose if this runs out?"
            row.addEventListener('click', e => {
                if (e.target.closest('button') || e.target.closest('input')) return;
                triggerHaptic('light');
                showIngredientUsage(name);
            });
            list.appendChild(row);
        });
    };

    // Rename an ingredient everywhere it appears. If the new name already exists,
    // this becomes a MERGE — the two shelf entries collapse into one and every
    // spec row is rewritten. Fixes twins like "Simple" vs "Simple Syrup".
    // Every spec that contains this ingredient, including via a batch it's in.
    function showIngredientUsage(name) {
        const low = name.toLowerCase();
        const direct = [];
        Object.keys(recipeVault || {}).forEach(spec => {
            if ((recipeVault[spec] || []).some(i => (i.name || '').toLowerCase() === low)) direct.push(spec);
        });
        // Roll sub-batches up to the drink that owns them
        const byDrink = new Map();
        direct.forEach(spec => {
            const i = spec.indexOf(' — ');
            const owner = i > -1 ? spec.slice(0, i) : spec;
            const via = i > -1 ? spec.slice(i + 3) : null;
            if (isStandaloneName(spec)) { byDrink.set(standaloneLabel(spec), 'batch'); return; }
            if (!byDrink.has(owner)) byDrink.set(owner, via);
            else if (via && byDrink.get(owner) === null) byDrink.set(owner, via);
        });

        document.getElementById('selection-modal-title').innerText = name.toUpperCase();
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'usage-list';
        if (!byDrink.size) {
            wrap.innerHTML = `<div class="usage-empty">Not used in any spec yet.</div>`;
        } else {
            wrap.innerHTML = `<div class="usage-count">USED IN ${byDrink.size} SPEC${byDrink.size > 1 ? 'S' : ''}</div>`;
            [...byDrink.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([drink, via]) => {
                wrap.insertAdjacentHTML('beforeend',
                    `<div class="usage-row"><span class="usage-name">${drink}</span>${via ? `<span class="usage-via">${via === 'batch' ? 'batch' : via}</span>` : ''}</div>`);
            });
        }
        const act = document.createElement('div');
        act.className = 'modal-actions';
        act.innerHTML = `<button class="btn-secondary">CLOSE</button>`;
        act.children[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); });
        wrap.appendChild(act);
        list.appendChild(wrap);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    async function renameShelfIngredient(oldName) {
        openSelectModal('RENAME INGREDIENT', [], null, {
            placeholder: 'New name…',
            btnLabel: 'NEXT',
            prefill: oldName,
            onSubmit: async (val) => {
                const newName = capitalize((val || '').trim());
                if (!newName || newName === oldName) return;
                const isMerge = !!shelfData[newName];

                // Which specs mention the old name?
                const affected = [];
                Object.keys(recipeVault).forEach(specName => {
                    if ((recipeVault[specName] || []).some(i => i.name === oldName)) affected.push(specName);
                });

                const doIt = async () => {
                    showLoader(isMerge ? "MERGING…" : "RENAMING…");
                    try {
                        for (const specName of affected) {
                            const rows = [];
                            const seen = new Set();
                            (recipeVault[specName] || []).forEach(ing => {
                                const nm = ing.name === oldName ? newName : ing.name;
                                // merging can create a duplicate line in one spec — combine amounts
                                if (seen.has(nm.toLowerCase())) {
                                    const prev = rows.find(r => r.ingredientName.toLowerCase() === nm.toLowerCase());
                                    if (prev) prev.amount += (ing.amount || 0);
                                    return;
                                }
                                seen.add(nm.toLowerCase());
                                rows.push({
                                    cocktailName: specName, ingredientName: nm, amount: ing.amount,
                                    bottleSize: 0, categoryTag: ing.color, unit: ing.unit || ''
                                });
                            });
                            await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: specName }) });
                            await fetch(API_URL, { method: 'POST', body: JSON.stringify(rows) });
                        }
                        // Shelf side: carry settings over, drop the old entry
                        const oldEntry = shelfData[oldName];
                        if (!shelfData[newName] && oldEntry) shelfData[newName] = oldEntry;
                        const oldBottle = getIngBottleSize(oldName);
                        if (oldBottle && !isMerge) setIngBottleSize(newName, oldBottle);
                        delete shelfData[oldName];
                        saveShelf();
                        await loadVault();
                        renderShelf();
                        showToast(isMerge ? `Merged into "${newName}"` : `Renamed to "${newName}"`);
                    } catch (e) {
                        hideLoader();
                        showToast("Rename failed — check connection");
                    }
                };

                if (isMerge) {
                    setTimeout(() => openConfirmModal({
                        title: 'MERGE INGREDIENTS',
                        message: `"${newName}" already exists. Merge "${oldName}" into it?\n\n${affected.length} spec${affected.length === 1 ? '' : 's'} will be updated.`,
                        confirmLabel: 'MERGE',
                        onConfirm: doIt
                    }), 350);
                } else if (affected.length) {
                    setTimeout(() => openConfirmModal({
                        title: 'RENAME INGREDIENT',
                        message: `Rename "${oldName}" to "${newName}" in ${affected.length} spec${affected.length === 1 ? '' : 's'}?`,
                        confirmLabel: 'RENAME',
                        onConfirm: doIt
                    }), 350);
                } else {
                    doIt();
                }
            }
        });
    }

    loadShelf();
    refreshShelfDatalist();
    renderShelf();
    document.getElementById('shelf-add-btn')?.addEventListener('click', () => {
        triggerHaptic('light');
        toggleShelfAddForm();
    });

    const legacyLockBtn = document.getElementById('edit-toggle');
    if (legacyLockBtn) legacyLockBtn.remove();

    function expandSpecBuilder() {
        const panel = document.getElementById('admin-parser-ui');
        panel?.classList.add('open');
        document.getElementById('new-spec-btn')?.classList.add('hidden');
        document.getElementById('builder-content')?.classList.remove('hidden');
        document.getElementById('builder-save-bar')?.classList.remove('hidden');
        // The way in now sits below the builder, so bring the builder to the eye.
        try { panel?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch {}
    }
    function collapseSpecBuilder() {
        document.getElementById('admin-parser-ui')?.classList.remove('open');
        document.getElementById('new-spec-btn')?.classList.remove('hidden');
        document.getElementById('builder-content')?.classList.add('hidden');
        document.getElementById('builder-save-bar')?.classList.add('hidden');
    }
    window.expandSpecBuilder = expandSpecBuilder;
    window.collapseSpecBuilder = collapseSpecBuilder;
    document.querySelectorAll('.spec-kind-pill').forEach(pill => {
        pill.addEventListener('click', () => {
            triggerHaptic('light');
            builderKind = pill.getAttribute('data-kind');
            applyBuilderKind();
        });
    });
    document.getElementById('standalone-bottle-input')?.addEventListener('input', (e) => {
        standaloneBottleML = parseFloat(e.target.value) || 700;
    });
    applyBuilderKind();

    document.getElementById('new-spec-btn')?.addEventListener('click', () => {
        triggerHaptic('light');
        expandSpecBuilder();
    });
    document.getElementById('cancel-spec-btn')?.addEventListener('click', () => {
        triggerHaptic('light');
        resetBuilder();
    });

    if (!document.getElementById('action-sheet-modal')) {
        document.body.insertAdjacentHTML('beforeend', `
            <div id="action-sheet-modal" class="modal-overlay hidden">
                <div class="action-sheet">
                    <div class="action-sheet-title"></div>
                    <button class="action-sheet-btn" data-action="edit">EDIT SPEC</button>
                    <button class="action-sheet-btn" data-action="rename">RENAME</button>
                    <button class="action-sheet-btn" data-action="set-type">SET TYPE</button>
                    <button class="action-sheet-btn" data-action="u21">ADD 18+ VERSION</button>
                    <button class="action-sheet-btn" data-action="offmenu">TAKE OFF MENU</button>
                    <button class="action-sheet-btn action-sheet-danger" data-action="delete">DELETE</button>
                    <button class="action-sheet-btn action-sheet-cancel" data-action="cancel">CANCEL</button>
                </div>
            </div>
        `);
        const sheet = document.getElementById('action-sheet-modal');
        sheet.addEventListener('click', (e) => {
            if (e.target === sheet) { sheet.classList.add('hidden'); return; }
            const action = e.target.getAttribute('data-action');
            if (!action) return;
            const cocktailName = sheet.dataset.cocktailName;
            sheet.classList.add('hidden');
            if (action === 'set-type' && cocktailName) {
                setTimeout(() => {
                    openSelectModal('SET TYPE', DRINK_TYPES.map(t => ({
                        label: DRINK_TYPE_LABELS[t].replace(/S$/, '') === 'SIGNATURE' ? 'Signature'
                             : (t === 'twist' ? 'Twist' : 'Classic'),
                        value: t
                    })), (t) => {
                        setDrinkType(cocktailName, t);
                        renderVault();
                        showToast(`Set to ${t === 'twist' ? 'Twist' : t === 'classic' ? 'Classic' : 'Signature'}`);
                    });
                }, 250);
            }
            else if (action === 'u21' && cocktailName) addU21Version(cocktailName);
            else if (action === 'edit' && cocktailName) editSpec(cocktailName);
            else if (action === 'rename' && cocktailName) {
                // In the mocktails view this names the MOCKTAIL only — renaming the
                // spec there would also rename the alcoholic version.
                if (vaultFilter === 'mocktails') {
                    openSelectModal('MOCKTAIL NAME', [], null, {
                        placeholder: 'Mocktail name…',
                        btnLabel: 'SET',
                        prefill: getMocktailName(cocktailName),
                        onSubmit: (v) => {
                            const nm = capitalize((v || '').trim());
                            setMocktailName(cocktailName, nm);
                            renderVault();
                            showToast(nm ? `Mocktail named "${nm}"` : 'Mocktail name reset');
                        }
                    });
                } else renameSpec(cocktailName);
            }
            else if (action === 'offmenu' && cocktailName) {
                const wasHidden = isHiddenSpec(cocktailName);
                toggleHiddenSpec(cocktailName);
                renderVault();
                if (typeof renderOpsList === 'function') renderOpsList();
                showToast(wasHidden ? `${cocktailName} back on the menu` : `${cocktailName} taken off the menu`);
            }
            else if (action === 'delete' && cocktailName) deleteSpec(cocktailName);
        });
    }
    window.openActionSheet = (cocktailName) => {
        const sheet = document.getElementById('action-sheet-modal');
        if (!sheet) return;
        const inMocktails = (vaultFilter === 'mocktails');
        sheet.dataset.cocktailName = cocktailName;
        sheet.querySelector('.action-sheet-title').innerText =
            inMocktails ? getMocktailName(cocktailName) : cocktailName;
        const typeBtn = sheet.querySelector('[data-action="set-type"]');
        if (typeBtn) typeBtn.classList.toggle('hidden', inMocktails || isStandaloneName(cocktailName));
        const u21Btn = sheet.querySelector('[data-action="u21"]');
        if (u21Btn) {
            const has = !!recipeVault[`${cocktailName} — 18+`];
            u21Btn.innerText = has ? 'REMOVE 18+ VERSION' : 'ADD 18+ VERSION';
            u21Btn.classList.toggle('hidden', inMocktails || isStandaloneName(cocktailName));
        }
        const renameBtn = sheet.querySelector('[data-action="rename"]');
        if (renameBtn) renameBtn.innerText = inMocktails ? 'RENAME MOCKTAIL' : 'RENAME';
        // Deleting from the mocktails view would delete the whole drink — hide it
        const delBtn = sheet.querySelector('[data-action="delete"]');
        if (delBtn) delBtn.classList.toggle('hidden', inMocktails);
        const offBtn = sheet.querySelector('[data-action="offmenu"]');
        if (offBtn) {
            offBtn.innerText = isHiddenSpec(cocktailName) ? 'PUT BACK ON MENU' : 'TAKE OFF MENU';
            offBtn.classList.toggle('hidden', inMocktails);
        }
        sheet.classList.remove('hidden');
        pushSheetState();
    };
    
    // --- EDIT & DELETE ---
    window.editSpec = (name) => {
        triggerHaptic('heavy');
        editingCocktailName = name;
        if (isStandaloneName(name)) {
            builderKind = 'batch';
            standaloneBottleML = getBatchSize(name);
            const sbi = document.getElementById('standalone-bottle-input');
            if (sbi) sbi.value = standaloneBottleML;
            builderState = { name: standaloneLabel(name), sections: [{ name: 'MAIN', ingredients: [] }] };
            (recipeVault[name] || []).forEach(ing => {
                builderState.sections[0].ingredients.push(toBuilderIng(ing));
            });
            document.getElementById('builder-name').value = standaloneLabel(name);
            applyBuilderKind();
            renderBuilder();
            if (typeof expandSpecBuilder === 'function') expandSpecBuilder();
            document.getElementById('scroll-area').scrollTop = 0;
            return;
        }
        builderKind = 'cocktail';
        applyBuilderKind();
        const related = [name, ...Object.keys(recipeVault).filter(n => n.startsWith(name + ' — '))];
        builderState = { name: name, sections: [] };
        related.forEach(sectionName => {
            const isMain = sectionName === name;
            const secLabel = isMain ? 'MAIN' : sectionName.replace(name + ' — ', '');
            const sec = { name: secLabel, ingredients: [] };
            if (!isMain && isBatchSection(secLabel)) {
                sec.bottleML = getBatchSize(sectionName);
                const y = getBatchYield(sectionName);
                if (y) sec.yieldML = y;
            }
            (recipeVault[sectionName] || []).forEach(ing => {
                sec.ingredients.push(toBuilderIng(ing));
            });
            builderState.sections.push(sec);
        });
        const BUILDER_RANK = (n) => {
            const l = (n || '').toLowerCase();
            if (l === 'main') return 0;
            if (/spirit/.test(l)) return 1;
            if (/juice/.test(l)) return 2;
            if (/espresso|coffee/.test(l)) return 3;
            if (/clarified/.test(l)) return 4;
            if (/cream/.test(l)) return 5;
            if (/^18\+|u21/.test(l)) return 5;
            if (/mocktail/.test(l)) return 6;
            return 7;
        };
        builderState.sections.sort((a, b) => BUILDER_RANK(a.name) - BUILDER_RANK(b.name));
        document.getElementById('builder-name').value = name;
        renderBuilder();
        if (typeof expandSpecBuilder === 'function') expandSpecBuilder();
        document.getElementById('scroll-area').scrollTop = 0;
    };

    // Rename a cocktail (or standalone batch) and carry every sub-batch,
    // linked prep task and stored batch setting across to the new name.
    window.renameSpec = (name) => {
        const isStandalone = isStandaloneName(name);
        const currentLabel = isStandalone ? standaloneLabel(name) : name;
        openSelectModal('RENAME', [], null, {
            placeholder: 'New name…',
            btnLabel: 'RENAME',
            prefill: currentLabel,
            onSubmit: async (val) => {
                const newLabel = capitalize((val || '').trim());
                if (!newLabel || newLabel === currentLabel) return;
                const newFull = isStandalone ? `${STANDALONE_OWNER} — ${newLabel}` : newLabel;
                if (recipeVault[newFull]) {
                    openAlertModal({ title: 'NAME TAKEN', message: `"${newLabel}" already exists.` });
                    return;
                }
                const related = [name, ...Object.keys(recipeVault).filter(n => n.startsWith(name + ' — '))];
                const payload = [];
                related.forEach(secName => {
                    const suffix = secName === name ? '' : secName.slice(name.length);   // " — Spirit Batch"
                    const target = newFull + suffix;
                    // carry batch mode/size across to the new key
                    const mode = getBatchMode(secName);
                    if (mode) setBatchMode(target, mode);
                    const size = getBatchSize(secName);
                    if (size) setBatchSize(target, size);
                    (recipeVault[secName] || []).forEach(ing => {
                        payload.push({
                            cocktailName: target, ingredientName: ing.name, amount: ing.amount,
                            bottleSize: 0, categoryTag: ing.color, unit: ing.unit || ''
                        });
                    });
                });
                showLoader("RENAMING…");
                try {
                    for (const n of related) {
                        await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: n }) });
                    }
                    await fetch(API_URL, { method: 'POST', body: JSON.stringify(payload) });

                    // Re-point any prep task that linked to the old name
                    let tasksTouched = false;
                    ['opening', 'prep', 'closing', 'periodic', 'restock'].forEach(cat => {
                        (opsData[cat] || []).forEach(t => {
                            if (t.linkedSpec === name) { t.linkedSpec = newFull; tasksTouched = true; }
                            if (t.linkedSpec === STANDALONE_OWNER && t.linkedSection === currentLabel && isStandalone) {
                                t.linkedSection = newLabel; tasksTouched = true;
                            }
                            if (t.text === currentLabel || t.text === name) { t.text = newLabel; tasksTouched = true; }
                        });
                    });
                    if (tasksTouched) { saveOps(); renderOpsList(); }

                    await loadVault();
                    showToast(`Renamed to "${newLabel}"`);
                } catch (e) {
                    hideLoader();
                    showToast("Rename failed — check connection");
                }
            }
        });
    };

    // The 18+ swap is always the same: replace the alcoholic pour with Vodka U21
    // at the same volume, keep everything else. One tap rather than retyping it.
    window.addU21Version = async (name) => {
        const sectionName = `${name} — 18+`;
        if (recipeVault[sectionName]) {
            openConfirmModal({
                title: 'REMOVE 18+ VERSION',
                message: `Remove the 18+ version of "${name}"?`,
                confirmLabel: 'REMOVE',
                danger: true,
                onConfirm: async () => {
                    showLoader('REMOVING…');
                    try {
                        await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: sectionName }) });
                        await loadVault();
                        showToast('18+ version removed');
                    } catch (e) { hideLoader(); showToast('Failed — check connection'); }
                }
            });
            return;
        }
        const mainIngs = recipeVault[name] || [];
        if (!mainIngs.length) {
            openAlertModal({ title: 'NOTHING TO COPY', message: 'This spec has no MAIN ingredients yet.' });
            return;
        }
        // Alcohol = spirits, liqueurs, and any batch reference that carries them
        const isAlcoholic = (ing) => {
            if (ing.color === 'amber-glow' || ing.color === 'neon-cyan') return true;
            const sub = recipeVault[`${name} — ${ing.name}`];
            return !!(sub && sub.some(i => i.color === 'amber-glow' || i.color === 'neon-cyan'));
        };
        let swapVolume = 0;
        const rows = [];
        mainIngs.forEach(ing => {
            if (isAlcoholic(ing)) { swapVolume += (ing.amount || 0); return; }
            rows.push({
                cocktailName: sectionName, ingredientName: ing.name, amount: ing.amount,
                bottleSize: 0, categoryTag: ing.color, unit: ing.unit || ''
            });
        });
        if (swapVolume > 0) {
            rows.unshift({
                cocktailName: sectionName, ingredientName: 'Vodka U21', amount: swapVolume,
                bottleSize: 0, categoryTag: 'amber-glow', unit: ''
            });
        }
        if (!rows.length) {
            openAlertModal({ title: 'NOTHING TO COPY', message: "Couldn't build an 18+ version from this spec." });
            return;
        }
        showLoader('ADDING 18+…');
        try {
            await fetch(API_URL, { method: 'POST', body: JSON.stringify(rows) });
            await loadVault();
            showToast(`18+ version added${swapVolume ? ` · ${swapVolume}ml Vodka U21` : ''}`);
        } catch (e) { hideLoader(); showToast('Failed — check connection'); }
    };

    window.deleteSpec = (name) => {
        openConfirmModal({
            title: 'DELETE SPEC',
            message: `Delete "${name}"?`,
            confirmLabel: 'DELETE',
            danger: true,
            onConfirm: async () => {
                triggerHaptic('heavy');
                // Snapshot every row so UNDO can put it back exactly
                const related = [name, ...Object.keys(recipeVault).filter(n => n.startsWith(name + ' — '))];
                const snapshot = [];
                related.forEach(secName => {
                    (recipeVault[secName] || []).forEach(ing => {
                        snapshot.push({
                            cocktailName: secName, ingredientName: ing.name, amount: ing.amount,
                            bottleSize: 0, categoryTag: ing.color, unit: ing.unit || ''
                        });
                    });
                });
                showLoader("DELETING…");
                try {
                    for (const n of related) {
                        await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: n }) });
                    }
                    await loadVault();
                    showToast(`Deleted "${isStandaloneName(name) ? standaloneLabel(name) : name}"`, async () => {
                        showLoader("RESTORING…");
                        try {
                            await fetch(API_URL, { method: 'POST', body: JSON.stringify(snapshot) });
                            await loadVault();
                            showToast('Restored');
                        } catch (e) { hideLoader(); showToast("Couldn't restore — check connection"); }
                    });
                } catch (e) { hideLoader(); showToast("Delete failed — check connection"); }
            }
        });
    };

    // --- SMART PARSER ---
    const parseBtn = document.getElementById('parse-btn');
    if (parseBtn) {
        parseBtn.addEventListener('click', () => {
            triggerHaptic('light');
            const title = capitalize(document.getElementById('spec-title-input').value.trim());
            const text = document.getElementById('keep-paste-area').value;
            if(!title || !text) { openAlertModal({ title: 'MISSING INFO', message: 'Need both a cocktail title and recipe text.' }); return; }
            if (editingCocktailName && editingCocktailName !== title) editingCocktailName = null;

            parsedStagingData = [];
            const lines = text.split('\n');
            const lineRegex = /^(\d+(?:[.,]\d+)?)\s*(.+)$/;
            const ratioRegex = /^\d+\s*:\s*\d+\s+(.+)$/;
            const unitStrip = /^(?:ml|g|oz|cl|tbsp|tsp|dash(?:es)?|squeeze(?:s)?|pinch(?:es)?|drop(?:s)?|barspoon(?:s)?|bsp|cube(?:s)?|leaves|leaf|shot(?:s)?)\s+/i;
            const underscoreRegex = /^_+\s*(.+?)\s*_+$/;
            
            const batchHeaderRegex = /^(spirit\s*batch|juice\s*batch|cream(?:\s+batch)?|mocktail|.+\s+batch)\s*:?\s*$/i;

            const detectBatchType = (raw) => {
                const low = raw.toLowerCase();
                if (/spirit\s*batch/.test(low)) return 'Spirit Batch';
                if (/juice\s*batch/.test(low)) return 'Juice Batch';
                if (/mocktail/.test(low)) return 'Mocktail';
                if (/cream/.test(low)) return 'Cream';
                return capitalize(raw.replace(/:$/, '').trim());
            };

            const categorize = categorizeIngredient;

            let currentSection = title;
            lines.forEach(line => {
                const trimmed = line.trim();
                if (!trimmed) return;

                const underscoreMatch = trimmed.match(underscoreRegex);
                if (underscoreMatch) {
                    currentSection = `${title} — ${detectBatchType(underscoreMatch[1])}`;
                    return;
                }

                if (!/^\d/.test(trimmed) && batchHeaderRegex.test(trimmed)) {
                    currentSection = `${title} — ${detectBatchType(trimmed)}`;
                    return;
                }

                const ratioMatch = trimmed.match(ratioRegex);
                if (ratioMatch) {
                    const parts = ratioMatch[1].split(/\s+and\s+/i);
                    parts.forEach(p => {
                        const name = capitalize(p.trim());
                        if (!name) return;
                        parsedStagingData.push({ cocktailName: currentSection, ingredientName: name, amount: 0, bottleSize: 0, categoryTag: categorize(name) });
                    });
                    return;
                }

                const ingMatch = trimmed.match(lineRegex);
                if (ingMatch) {
                    const amt = parseFloat(ingMatch[1].replace(',', '.'));
                    const rest = ingMatch[2].replace(unitStrip, '').trim();
                    if (!rest) return;
                    const name = capitalize(rest);
                    parsedStagingData.push({ cocktailName: currentSection, ingredientName: name, amount: amt, bottleSize: 0, categoryTag: categorize(name) });
                    return;
                }
            });
            renderStagingArea();
        });
    }

    function renderStagingArea() {
        const container = document.getElementById('staging-area');
        const list = document.getElementById('staging-list');
        list.innerHTML = '';
        
        if(parsedStagingData.length === 0) {
            container.classList.add('hidden');
            openAlertModal({ title: 'NO INGREDIENTS', message: "Couldn't find any ingredients. Check your format (e.g., '30ml Gin')." });
            return;
        }

        const labels = { 'amber-glow': 'SPIRIT', 'neon-cyan': 'LIQUEUR', 'magenta-glow': 'SYRUP', 'juice-glow': 'JUICE' };
        const groups = {};
        parsedStagingData.forEach((ing, i) => {
            if (!groups[ing.cocktailName]) groups[ing.cocktailName] = [];
            groups[ing.cocktailName].push({ ing, originalIndex: i });
        });

        Object.entries(groups).forEach(([sectionName, items]) => {
            const header = document.createElement('div');
            header.className = 'staging-section-header';
            header.innerText = sectionName;
            list.appendChild(header);
            
            items.forEach(({ ing, originalIndex }) => {
                const row = document.createElement('div');
                row.className = 'staging-row';
                row.innerHTML = `
                    <div class="staging-inputs">
                        <input type="number" class="stage-amt" value="${ing.amount}" onchange="updateStaging(${originalIndex}, 'amount', this.value)">
                        <input type="text" class="stage-name" value="${ing.ingredientName}" onchange="updateStaging(${originalIndex}, 'ingredientName', this.value)">
                    </div>
                    <button class="stage-cat ${ing.categoryTag}" onclick="cycleCategory(${originalIndex})">${labels[ing.categoryTag]}</button>
                `;
                list.appendChild(row);
            });
        });
        container.classList.remove('hidden');
    }

    window.updateStaging = (index, field, val) => {
        if(field === 'amount') parsedStagingData[index].amount = parseFloat(val);
        else parsedStagingData[index][field] = capitalize(val);
    };

    window.cycleCategory = (index) => {
        triggerHaptic('light');
        const tags = ['amber-glow', 'neon-cyan', 'magenta-glow', 'juice-glow', 'mixer-fizz'];
        const labels = { 'amber-glow': 'SPIRIT', 'neon-cyan': 'LIQUEUR', 'magenta-glow': 'SYRUP', 'juice-glow': 'JUICE' };
        let curr = tags.indexOf(parsedStagingData[index].categoryTag);
        let next = (curr + 1) % tags.length;
        const newTag = tags[next];
        parsedStagingData[index].categoryTag = newTag;
        const rows = document.querySelectorAll('#staging-list .staging-row');
        if (rows[index]) {
            const btn = rows[index].querySelector('.stage-cat');
            if (btn) { btn.className = `stage-cat ${newTag}`; btn.innerText = labels[newTag]; }
        }
    };

    const syncBtn = document.getElementById('sync-vault-btn');
    if (syncBtn) {
        syncBtn.addEventListener('click', async () => {
            if(parsedStagingData.length === 0) return;
            triggerHaptic('heavy');
            showLoader("PUSHING TO CODEX…");
            try {
                if (editingCocktailName) {
                    const toDelete = [editingCocktailName, ...Object.keys(recipeVault).filter(n => n.startsWith(editingCocktailName + ' — '))];
                    for (const n of toDelete) {
                        await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'delete', cocktailName: n }) });
                    }
                }
                await fetch(API_URL, { method: 'POST', body: JSON.stringify(parsedStagingData) });
                
                document.getElementById('spec-title-input').value = '';
                document.getElementById('keep-paste-area').value = '';
                document.getElementById('staging-area').classList.add('hidden');
                parsedStagingData = [];
                editingCocktailName = null;
                
                await loadVault();
            } catch (e) { hideLoader(); }
        });
    }

    // --- THE LAB ---
    // The preparations list is the whole tab now. BUILD was "base weight ->
    // water", which is exactly what a prep row does, and FIXER lives inside the
    // row that already knows the target and the batch weight.

    // --- OPS MODULE ENGINE ---
    const OPS_KEY = 'codex_ops_v1';
    let opsData = { opening: [], prep: [], closing: [], periodic: [], restock: [] };
    let activeOpsCategory = 'prep';

    // --- OPS CLOUD SYNC (per-task rows; multi-user safe) ---
    // Each task is its own sheet row keyed by taskId. Only CHANGED tasks are
    // pushed, and the server rejects a write whose updatedAt is older than what
    // it holds — so two people ticking different tasks never clobber each other.
    // Deletes become tombstones so they propagate instead of resurrecting.
    const OPS_DEVICE_KEY = 'codex_device_name';
    const OPS_PUSHED_KEY = 'codex_ops_pushed_v1';   // id -> {sig, updatedAt}
    const OPS_PULLTS_KEY = 'codex_ops_pull_ts_v1';
    const SETTINGS_PULLTS_KEY = 'codex_settings_pull_ts_v1';
    let opsPushTimer = null;
    let opsSyncState = 'idle';

    function getDeviceName() {
        return localStorage.getItem(OPS_DEVICE_KEY) || '';
    }
    function setDeviceName(n) {
        try { localStorage.setItem(OPS_DEVICE_KEY, n); } catch {}
    }
    // First launch on a device: ask who this is, so shared history reads
    // "Done Jun 24 by Jack" rather than an anonymous device id.
    function ensureDeviceName() {
        if (getDeviceName()) return;
        setTimeout(() => {
            openSelectModal('WHO ARE YOU?', [], null, {
                placeholder: 'Your name…',
                btnLabel: 'SET',
                onSubmit: (v) => {
                    const n = (v || '').trim();
                    if (n) { setDeviceName(capitalize(n)); renderOpsList(); }
                }
            });
        }, 900);
    }

    const newTaskId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

    function loadPushed() {
        try { return JSON.parse(localStorage.getItem(OPS_PUSHED_KEY)) || {}; } catch { return {}; }
    }
    function savePushed(m) {
        try { localStorage.setItem(OPS_PUSHED_KEY, JSON.stringify(m)); } catch {}
    }
    // Signature of the meaningful fields — used to detect what actually changed
    function taskSig(t, cat) {
        return JSON.stringify([cat, t.text, !!t.completed, t.intervalDays || '', t.lastCompleted || '',
            t.log || [], t.subtasks || [], t.kind || '', t.qty || '', t.made || '', t.bottleML || '',
            t.linkedSpec || '', t.linkedSection || '', t.orderIndex, !!t.urgent]);
    }

    const OPS_CATS = ['opening', 'prep', 'closing', 'periodic', 'restock'];

    // Give every task an id + order, then work out which ones changed since the
    // last successful push. Returns the list of tasks to send (incl. tombstones).
    function collectDirtyTasks() {
        const pushed = loadPushed();
        const now = Date.now();
        const dirty = [];
        const liveIds = new Set();

        OPS_CATS.forEach(cat => {
            (opsData[cat] || []).forEach((t, idx) => {
                if (!t.taskId) t.taskId = newTaskId();
                if (t.orderIndex === undefined || t.orderIndex === null) t.orderIndex = (idx + 1) * 1000;
                liveIds.add(t.taskId);
                const sig = taskSig(t, cat);
                const prev = pushed[t.taskId];
                if (!prev || prev.sig !== sig) {
                    t.updatedAt = now;
                    dirty.push(Object.assign({}, t, {
                        category: cat, deleted: false,
                        updatedBy: getDeviceName() || 'unknown'
                    }));
                }
            });
        });

        // Anything we pushed before that no longer exists locally = deleted
        Object.keys(pushed).forEach(id => {
            if (!liveIds.has(id) && !pushed[id].tombstoned) {
                dirty.push({ taskId: id, deleted: true, updatedAt: now, updatedBy: getDeviceName() || 'unknown' });
            }
        });
        return dirty;
    }

    function setOpsSyncBadge(state, extra) {
        opsSyncState = state;
        const el = document.getElementById('ops-sync-badge');
        if (!el) return;
        const map = {
            idle:    ['', ''],
            syncing: ['SYNCING…', 'syncing'],
            ok:      ['SYNCED', 'ok'],
            offline: ['OFFLINE — SAVED LOCALLY', 'offline']
        };
        const [text, cls] = map[state] || ['', ''];
        el.innerText = extra ? `${text} ${extra}` : text;
        el.className = 'ops-sync-badge ' + cls;
    }

    function scheduleOpsPush() {
        clearTimeout(opsPushTimer);
        opsPushTimer = setTimeout(pushOpsToCloud, 2000);
    }

    async function pushOpsToCloud() {
        const dirty = collectDirtyTasks();
        if (!dirty.length) return;
        setOpsSyncBadge('syncing');
        try {
            await fetch(API_URL, {
                method: 'POST',
                body: JSON.stringify({ type: 'opsTasks', device: getDeviceName(), tasks: dirty })
            });
            // Record what we sent so we can detect the next change
            const pushed = loadPushed();
            dirty.forEach(t => {
                if (t.deleted) pushed[t.taskId] = { sig: '', updatedAt: t.updatedAt, tombstoned: true };
                else pushed[t.taskId] = { sig: taskSig(t, t.category), updatedAt: t.updatedAt };
            });
            savePushed(pushed);
            saveOpsLocalOnly();   // persist the ids/updatedAt we just assigned
            setOpsSyncBadge('ok');
            setTimeout(() => { if (opsSyncState === 'ok') setOpsSyncBadge('idle'); }, 2000);
        } catch (e) {
            console.error('OPS push failed — retries on next change/open', e);
            setOpsSyncBadge('offline');
        }
    }

    async function pullOpsFromCloud() {
        setOpsSyncBadge('syncing');
        const since = parseFloat(localStorage.getItem(OPS_PULLTS_KEY)) || 0;
        try {
            const res = await fetch(`${API_URL}?type=ops&since=${since}`);
            if (!res.ok) throw new Error('bad response');
            const payload = await res.json();
            const incoming = payload.tasks || [];
            let changed = false;

            incoming.forEach(remote => {
                if (!remote.taskId) return;
                // find it locally, whichever bucket it's in
                let foundCat = null, foundIdx = -1;
                OPS_CATS.forEach(cat => {
                    const i = (opsData[cat] || []).findIndex(t => t.taskId === remote.taskId);
                    if (i >= 0) { foundCat = cat; foundIdx = i; }
                });
                const localTask = foundCat ? opsData[foundCat][foundIdx] : null;
                const localUpd = localTask ? (localTask.updatedAt || 0) : 0;
                if (localTask && localUpd >= (remote.updatedAt || 0)) return;  // ours is newer, or is this same version

                if (remote.deleted) {
                    if (localTask) { opsData[foundCat].splice(foundIdx, 1); changed = true; }
                    return;
                }
                const cat = remote.category || foundCat || 'prep';
                const merged = {
                    taskId: remote.taskId,
                    text: remote.text || '',
                    completed: !!remote.completed,
                    orderIndex: remote.orderIndex,
                    subtasks: remote.subtasks || [],
                    log: remote.log || [],
                    updatedAt: remote.updatedAt || 0,
                    updatedBy: remote.updatedBy || ''
                };
                if (remote.urgent)        merged.urgent        = true;
                if (remote.made)          merged.made          = parseFloat(remote.made);
                if (remote.intervalDays)  merged.intervalDays  = parseFloat(remote.intervalDays);
                if (remote.lastCompleted) merged.lastCompleted = parseFloat(remote.lastCompleted);
                if (remote.kind)          merged.kind          = remote.kind;
                if (remote.qty)           merged.qty           = parseFloat(remote.qty);
                if (remote.bottleML)      merged.bottleML      = parseFloat(remote.bottleML);
                if (remote.linkedSpec)    merged.linkedSpec    = remote.linkedSpec;
                if (remote.linkedSection) merged.linkedSection = remote.linkedSection;

                if (localTask && foundCat === cat) opsData[cat][foundIdx] = merged;
                else {
                    if (localTask) opsData[foundCat].splice(foundIdx, 1);   // moved category
                    if (!opsData[cat]) opsData[cat] = [];
                    opsData[cat].push(merged);
                }
                changed = true;
                // treat pulled state as already-pushed so we don't echo it back
                const pushed = loadPushed();
                pushed[remote.taskId] = { sig: taskSig(merged, cat), updatedAt: merged.updatedAt };
                savePushed(pushed);
            });

            if (changed) {
                OPS_CATS.forEach(cat => {
                    (opsData[cat] || []).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
                });
                saveOpsLocalOnly();
                renderOpsList();
            }
            if (payload.now) localStorage.setItem(OPS_PULLTS_KEY, String(payload.now));
            setOpsSyncBadge('ok');
            setTimeout(() => { if (opsSyncState === 'ok') setOpsSyncBadge('idle'); }, 2000);
        } catch (e) {
            console.error('OPS pull failed — using local copy', e);
            setOpsSyncBadge('offline');
        }
    }

    // --- SHARED SETTINGS (bottle sizes, batch modes, shelf) ---
    // --- SHARED SETTINGS (per-ENTRY rows, not one blob per scope) ---
    // A blob would mean two people editing the shelf clobber each other. Each
    // entry syncs on its own row with its own timestamp, so edits to different
    // ingredients (or different batches) never collide.
    const SYNCED_SETTING_KEYS = [
        ['ing_bottles', 'codex_ing_bottles_v1'],
        ['batch_modes', 'codex_batch_modes_v1'],
        ['mocktail_names', 'codex_mocktail_names_v1'],
        ['drink_types', 'codex_drink_types_v1'],
        ['batch_sizes', 'codex_batch_sizes_v1'],
        ['batch_yields', 'codex_batch_yields_v1'],
        ['shelf',       'codex_shelf_v1'],
        ['preps',       'codex_preps_v1'],
        ['prep_runs',   'codex_prep_runs_v1'],
        ['hidden',      'codex_hidden_v1'],
        ['clarify',     'codex_clarify_v1'],
        ['method',      'codex_method_v1']
    ];
    const SETTINGS_PUSHED_KEY = 'codex_settings_pushed_v1';   // "scope:entry" -> {sig, ts}

    const readScope = (lsKey) => {
        try { return JSON.parse(localStorage.getItem(lsKey) || '{}') || {}; } catch { return {}; }
    };
    const loadSettingsPushed = () => {
        try { return JSON.parse(localStorage.getItem(SETTINGS_PUSHED_KEY)) || {}; } catch { return {}; }
    };
    const saveSettingsPushed = (m) => {
        try { localStorage.setItem(SETTINGS_PUSHED_KEY, JSON.stringify(m)); } catch {}
    };

    function scheduleSettingsPush() {
        clearTimeout(settingsPushTimer);
        settingsPushTimer = setTimeout(pushSettings, 2500);
    }

    async function pushSettings() {
        const pushed = loadSettingsPushed();
        const now = Date.now();
        const payload = [];
        const seen = new Set();

        SYNCED_SETTING_KEYS.forEach(([scope, lsKey]) => {
            const obj = readScope(lsKey);
            Object.keys(obj).forEach(entry => {
                const key = `${scope}:${entry}`;
                seen.add(key);
                const sig = JSON.stringify(obj[entry]);
                if (!pushed[key] || pushed[key].sig !== sig) {
                    payload.push({ key, value: obj[entry], updatedAt: now, updatedBy: getDeviceName() });
                }
            });
        });
        // Entries we pushed before that are gone locally = deletions (tombstone)
        Object.keys(pushed).forEach(key => {
            if (!seen.has(key) && !pushed[key].deleted) {
                payload.push({ key, value: null, updatedAt: now, updatedBy: getDeviceName() });
            }
        });
        if (!payload.length) return;

        try {
            await fetch(API_URL, {
                method: 'POST',
                body: JSON.stringify({ type: 'settings', device: getDeviceName(), settings: payload })
            });
            payload.forEach(p => {
                pushed[p.key] = p.value === null
                    ? { sig: '', ts: p.updatedAt, deleted: true }
                    : { sig: JSON.stringify(p.value), ts: p.updatedAt };
            });
            saveSettingsPushed(pushed);
        } catch (e) {
            console.error('Settings push failed — retries on next change/open', e);
        }
    }

    // A sync landing mid-edit used to rebuild the shelf and throw away whatever
    // was half-typed into it — the field was gone before blur fired, so the
    // change event never ran. Data still lands immediately; only the redraw waits.
    const isTyping = () => {
        const a = document.activeElement;
        return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
    };
    let pendingRedraw = null;
    function redrawWhenFree(fn) {
        if (!isTyping()) return fn();
        pendingRedraw = fn;
        const a = document.activeElement;
        a.addEventListener('blur', () => {
            const p = pendingRedraw; pendingRedraw = null;
            if (p) setTimeout(p, 60);
        }, { once: true });
    }

    async function pullSettings() {
        const since = parseFloat(localStorage.getItem(SETTINGS_PULLTS_KEY)) || 0;
        try {
            const res = await fetch(`${API_URL}?type=settings&since=${since}`);
            if (!res.ok) return;
            const data = await res.json();
            const pushed = loadSettingsPushed();
            const scopes = {};
            let changed = false;

            (data.settings || []).forEach(s => {
                if (!s.key) return;
                const i = String(s.key).indexOf(':');
                if (i < 0) return;                                  // legacy whole-blob row — ignore
                const scope = s.key.slice(0, i), entry = s.key.slice(i + 1);
                const def = SYNCED_SETTING_KEYS.find(([k]) => k === scope);
                if (!def) return;
                if (!scopes[def[1]]) scopes[def[1]] = readScope(def[1]);
                // ours newer? keep ours
                const localTs = pushed[s.key] ? pushed[s.key].ts : 0;
                if (localTs > (s.updatedAt || 0)) return;
                if (s.value === null || s.value === undefined) delete scopes[def[1]][entry];
                else scopes[def[1]][entry] = s.value;
                pushed[s.key] = s.value == null
                    ? { sig: '', ts: s.updatedAt || 0, deleted: true }
                    : { sig: JSON.stringify(s.value), ts: s.updatedAt || 0 };
                changed = true;
            });

            if (changed) {
                Object.keys(scopes).forEach(lsKey => {
                    try { localStorage.setItem(lsKey, JSON.stringify(scopes[lsKey])); } catch {}
                });
                saveSettingsPushed(pushed);
                redrawWhenFree(() => {
                    if (typeof loadShelf === 'function') loadShelf();
                    if (typeof refreshShelfDatalist === 'function') refreshShelfDatalist();
                    if (typeof renderShelf === 'function') renderShelf();
                    if (typeof renderVault === 'function') renderVault();
                    if (typeof loadPreps === 'function') { loadPreps(); renderPreps(); }
                    if (typeof renderClarify === 'function') renderClarify();
                });
            }
            if (data.now) localStorage.setItem(SETTINGS_PULLTS_KEY, String(data.now));
        } catch (e) { console.error('Settings pull failed', e); }
    }

    // --- SHIFT PROGRESS ---
    const PROGRESS_DAY_MS = 1000 * 60 * 60 * 24;
    // A prep row is done when it is ticked off or the ring has reached its qty —
    // the same rule the row itself draws with.
    const isPrepTaskDone = (t) => !!t.completed || (t.made || 0) >= (t.qty || 1);
    // Worked out from the interval, not from the completed flag: that flag is only
    // auto-cleared while the UPKEEP list is on screen, so it goes stale.
    const isUpkeepDue = (t) => {
        if (!t.lastCompleted) return !t.completed;
        return Math.floor((Date.now() - t.lastCompleted) / PROGRESS_DAY_MS) >= (t.intervalDays || 30);
    };
    // --- UPKEEP PRESSURE ---
    // Lateness only means something next to the job's own cycle: two days on a
    // weekly task is the same pressure as a month on a yearly one. So the pill
    // climbs in three steps and the tab tells you before you open it.
    function upkeepPressure() {
        let due = 0, worst = 0;
        (opsData.periodic || []).forEach(t => {
            if (!isUpkeepDue(t)) return;
            due++;
            const iv = t.intervalDays || 30;
            const over = t.lastCompleted
                ? Math.floor((Date.now() - t.lastCompleted) / PROGRESS_DAY_MS) - iv : 0;
            worst = Math.max(worst, over / iv);
        });
        return { due, level: !due ? 0 : worst >= 1 ? 3 : worst >= 0.25 ? 2 : 1 };
    }

    function refreshUpkeepPill() {
        const pill = document.querySelector('.ops-pill[data-val="periodic"]');
        if (!pill) return;
        const { due, level } = upkeepPressure();
        pill.classList.remove('due-1', 'due-2', 'due-3');
        if (level) pill.classList.add('due-' + level);
        let badge = pill.querySelector('.ops-pill-badge');
        if (!due) { if (badge) badge.remove(); return; }
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'ops-pill-badge';
            pill.appendChild(badge);
        }
        badge.textContent = due;
    }

    const SHIFT_START_HOUR = 6;
    const shiftDayStart = (when) => {
        const x = new Date(when);
        if (x.getHours() < SHIFT_START_HOUR) x.setDate(x.getDate() - 1);
        x.setHours(SHIFT_START_HOUR, 0, 0, 0);
        return x.getTime();
    };
    const wasDoneToday = (t) => !!t.lastCompleted && t.lastCompleted >= shiftDayStart(Date.now());

    // --- OFF MENU ---
    // A drink that comes off the menu should stop cluttering the picker and the
    // Codex, without losing the recipe. Keyed by the drink, so all of its batches
    // go with it. Synced — a menu change is a menu change for everyone.
    const HIDDEN_KEY = 'codex_hidden_v1';
    const readHidden = () => {
        try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) || '{}') || {}; } catch { return {}; }
    };
    const isHiddenSpec = (name) => !!readHidden()[String(name || '').toLowerCase().trim()];
    const hiddenSpecNames = () => Object.values(readHidden()).filter(v => typeof v === 'string');
    function toggleHiddenSpec(name) {
        const k = String(name || '').toLowerCase().trim();
        if (!k) return;
        const map = readHidden();
        if (map[k]) delete map[k]; else map[k] = name;
        try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(map)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }

    // --- ROW SETTLE ---
    // Ticking a ring changes `completed` and the sort keys, so the row you are
    // tapping darts out from under your finger and you have to chase it. Hold the
    // order still while you are working the row, then let it settle into place.
    const ROW_SETTLE_MS = 3500;
    let lastPrepOrder = [];
    const rowFreeze = { until: 0, pos: null, timer: null };
    function freezeRowOrder() {
        if (Date.now() >= rowFreeze.until) {
            rowFreeze.pos = new Map(lastPrepOrder.map((idx, i) => [idx, i]));
        }
        rowFreeze.until = Date.now() + ROW_SETTLE_MS;
        clearTimeout(rowFreeze.timer);
        rowFreeze.timer = setTimeout(() => {
            rowFreeze.pos = null;
            rowFreeze.until = 0;
            renderOpsList();
        }, ROW_SETTLE_MS + 50);
    }
    const frozenPos = () => (rowFreeze.pos && Date.now() < rowFreeze.until) ? rowFreeze.pos : null;

    // --- PREP SECTION GROUPING ---
    // A task's group is its linked section. Hand-typed batches have no link and
    // land in a plain BATCHES bucket so nothing goes missing.
    const prepGroupOf = (t) => {
        if (t.kind === 'mise') return 'MISE';
        if (t.linkedSection) return String(t.linkedSection).toUpperCase().trim();
        return 'BATCHES';
    };
    // Spirit batch first — it is the bulk of the night. Then the other linked
    // sections alphabetically, then hand-typed batches, then MISE.
    const prepGroupRank = (g) => (g === 'MISE' ? 3 : g === 'BATCHES' ? 2 : g === 'SPIRIT BATCH' ? 0 : 1);
    // Under a "SPIRIT BATCH" header, "Blueberry Dream — Spirit Batch" says it twice.
    const prepRowLabel = (t) => {
        if (!t.linkedSection) return t.text;
        const suffix = ` — ${t.linkedSection}`;
        const txt = String(t.text || '');
        return txt.toLowerCase().endsWith(suffix.toLowerCase())
            ? txt.slice(0, txt.length - suffix.length) : txt;
    };

    // Three rows for one juice batch is never right — collapse them. Runs on
    // every load, so it also repairs whatever created them.
    function dedupePrepTasks() {
        const seen = new Map();
        const keep = [];
        let changed = false;
        (opsData.prep || []).forEach(t => {
            const k = (t.linkedSpec && t.linkedSection)
                ? `${t.linkedSpec} — ${t.linkedSection}`.toLowerCase().trim() : null;
            if (!k) { keep.push(t); return; }
            if (!seen.has(k)) { seen.set(k, t); keep.push(t); return; }
            const first = seen.get(k);
            first.qty  = Math.max(first.qty || 1, t.qty || 1);
            first.made = Math.max(first.made || 0, t.made || 0);
            if (t.urgent) first.urgent = true;
            if (t.lastCompleted && (!first.lastCompleted || t.lastCompleted > first.lastCompleted)) {
                first.lastCompleted = t.lastCompleted;
            }
            changed = true;
        });
        if (changed) { opsData.prep = keep; saveOps(); }
        return changed;
    }

    function loadOps() {
        try {
            const raw = localStorage.getItem(OPS_KEY);
            if (raw) opsData = JSON.parse(raw);
            opsLoadedOk = true;
        } catch (e) {
            console.error('Failed to load OPS data — trying backup');
        }
        // If the primary is missing/empty/corrupt but a backup holds tasks, restore from it
        if (opsTaskCount(opsData) === 0) {
            try {
                const backup = JSON.parse(localStorage.getItem(OPS_BACKUP_KEY) || 'null');
                if (opsTaskCount(backup) > 0) {
                    opsData = backup;
                    console.warn('Restored OPS data from backup.');
                }
            } catch {}
        }

        const now = new Date();
        // --- MIGRATIONS (run before wipe so shapes are correct) ---
        let migrated = false;
        // mid -> prep
        if (opsData.mid && Array.isArray(opsData.mid)) {
            opsData.prep = [...(opsData.prep || []), ...opsData.mid];
            delete opsData.mid;
            migrated = true;
        }
        // weekly + monthly -> periodic (stamp default interval if missing)
        if (!opsData.periodic) opsData.periodic = [];
        if (!opsData.restock) opsData.restock = [];
        if (opsData.weekly && Array.isArray(opsData.weekly)) {
            opsData.weekly.forEach(t => { if (!t.intervalDays) t.intervalDays = 7; opsData.periodic.push(t); });
            delete opsData.weekly;
            migrated = true;
        }
        if (opsData.monthly && Array.isArray(opsData.monthly)) {
            opsData.monthly.forEach(t => { if (!t.intervalDays) t.intervalDays = 30; opsData.periodic.push(t); });
            delete opsData.monthly;
            migrated = true;
        }
        // subtasks: string[] -> {text, done}[]  (idempotent — skips if already objects)
        ['opening', 'prep', 'closing', 'periodic', 'restock'].forEach(cat => {
            (opsData[cat] || []).forEach(t => {
                if (Array.isArray(t.subtasks)) {
                    t.subtasks = t.subtasks.map(s => typeof s === 'string' ? { text: s, done: false } : s);
                }
            });
        });
        // prep: classify kind (batch vs mise) + default qty — idempotent (only when kind missing)
        (opsData.prep || []).forEach(t => {
            if (!t.kind) {
                const isBatchText = /batch|mix|syrup|infus|cordial|shrub|puree|juice/i.test(t.text || '');
                t.kind = (t.linkedSpec || isBatchText) ? 'batch' : 'mise';
                migrated = true;
            }
            if (t.kind === 'batch' && !t.qty) { t.qty = 1; migrated = true; }
        });
        // periodic: seed log from lastCompleted — idempotent (only when log missing)
        (opsData.periodic || []).forEach(t => {
            if (!t.log) {
                t.log = t.lastCompleted ? [{ ts: t.lastCompleted }] : [];
                migrated = true;
            }
        });
        if (migrated) saveOps();

        // The sweep runs after the first render, so the toast has somewhere to land.
    }

    // Prep is a shift's work, so what you ticked on an earlier shift has no
    // business on tonight's board. Unfinished rows stay — that is still owed.
    // Self-limiting: once swept, nothing matches, so no marker to store.
    let sweptLastShift = false;
    function sweepLastShift() {
        if (sweptLastShift) return;
        sweptLastShift = true;
        const cutoff = shiftDayStart(Date.now());
        const doneAt = (t) => t.lastCompleted
            || (Array.isArray(t.log) && t.log.length ? t.log[t.log.length - 1].ts : 0);
        const stale = (t) => isPrepTaskDone(t) && doneAt(t) > 0 && doneAt(t) < cutoff;
        const removed = (opsData.prep || []).filter(stale);
        if (!removed.length) return;
        const snapshot = (opsData.prep || []).slice();
        opsData.prep = (opsData.prep || []).filter(t => !stale(t));
        saveOps();
        renderOpsList();
        showToast(`Cleared ${removed.length} from the last shift`, () => {
            opsData.prep = snapshot;
            saveOps();
            renderOpsList();
            showToast('Put back');
        });
    }

    const OPS_BACKUP_KEY = 'codex_ops_backup_v1';
    let opsLoadedOk = false;   // true once we've successfully read (or confirmed empty) storage

    function opsTaskCount(d) {
        if (!d) return 0;
        return ['opening', 'prep', 'closing', 'periodic', 'restock']
            .reduce((n, k) => n + (Array.isArray(d[k]) ? d[k].length : 0), 0);
    }

    function saveOps() {
        // SAFETY: never let an empty in-memory state overwrite real stored data.
        // The case this guards is a failed load — we hold nothing because the
        // read threw, not because the board was emptied on purpose.
        //
        // It used to refuse on an empty state alone, which also caught the
        // honest case: clear the whole board and the screen emptied while
        // storage kept every task, so they came back on the next open. A
        // successful read is the thing that tells the two apart.
        if (opsTaskCount(opsData) === 0 && !opsLoadedOk) {
            try {
                const existing = JSON.parse(localStorage.getItem(OPS_KEY) || 'null');
                if (opsTaskCount(existing) > 0) {
                    console.error('saveOps aborted: load failed, refusing to overwrite stored tasks.');
                    return;
                }
            } catch {}
        }
        saveOpsLocalOnly();
        scheduleOpsPush();
    }

    // Write to localStorage without triggering a cloud push (used when applying
    // state that just CAME from the cloud — avoids a pointless echo).
    function saveOpsLocalOnly() {
        const payload = JSON.stringify(opsData);
        localStorage.setItem(OPS_KEY, payload);
        // Rolling backup — only ever written when there is something worth keeping
        if (opsTaskCount(opsData) > 0) {
            try { localStorage.setItem(OPS_BACKUP_KEY, payload); } catch {}
        }
    }

    // --- BATCH PREP CARD ---
    // Batch bottles are 700ml unless a task says otherwise. Ingredient bottle
    // sizes default to 700ml and are overridable per ingredient (tap the figure).
    const BATCH_BOTTLE_ML = 700;
    const ING_BOTTLE_KEY = 'codex_ing_bottles_v1';
    // Batch definition mode, keyed by full batch name ("Cocktail — Section").
    // 'bottle' = amounts are literal for one bottle. 'drink' = legacy ratio, scaled up.
    // Stored locally until the sheet gains a mode column.
    // A mocktail isn't always just the virgin version of the same drink, so its
    // display name can be overridden. Default is "<Cocktail> Mocktail".
    // Signature / Twist / Classic — how the menu is grouped in the list.
    const DRINK_TYPE_KEY = 'codex_drink_types_v1';
    function loadDrinkTypes() {
        try { return JSON.parse(localStorage.getItem(DRINK_TYPE_KEY)) || {}; } catch { return {}; }
    }
    function getDrinkType(name) {
        return loadDrinkTypes()[(name || '').toLowerCase().trim()] || 'signature';
    }
    function setDrinkType(name, type) {
        const m = loadDrinkTypes();
        const k = (name || '').toLowerCase().trim();
        if (type && type !== 'signature') m[k] = type; else delete m[k];
        try { localStorage.setItem(DRINK_TYPE_KEY, JSON.stringify(m)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }

    const MOCKTAIL_NAME_KEY = 'codex_mocktail_names_v1';
    function loadMocktailNames() {
        try { return JSON.parse(localStorage.getItem(MOCKTAIL_NAME_KEY)) || {}; } catch { return {}; }
    }
    function getMocktailName(cocktail) {
        // Default appends the suffix; a name you set is used exactly as typed.
        return loadMocktailNames()[(cocktail || '').toLowerCase().trim()] || `${cocktail} Mocktail`;
    }
    function hasCustomMocktailName(cocktail) {
        return !!loadMocktailNames()[(cocktail || '').toLowerCase().trim()];
    }
    function setMocktailName(cocktail, name) {
        const m = loadMocktailNames();
        const k = (cocktail || '').toLowerCase().trim();
        if (name) m[k] = name; else delete m[k];
        try { localStorage.setItem(MOCKTAIL_NAME_KEY, JSON.stringify(m)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }

    const BATCH_MODE_KEY = 'codex_batch_modes_v1';
    const BATCH_SIZE_KEY = 'codex_batch_sizes_v1';
    // Measured yield — what you ACTUALLY get after clarifying, reducing or
    // diluting. Without it the app assumes yield = sum of ingredients.
    const BATCH_YIELD_KEY = 'codex_batch_yields_v1';
    function loadBatchYields() {
        try { return JSON.parse(localStorage.getItem(BATCH_YIELD_KEY)) || {}; } catch { return {}; }
    }
    function getBatchYield(fullName) {
        return loadBatchYields()[(fullName || '').toLowerCase().trim()] || 0;
    }
    function setBatchYield(fullName, ml) {
        const m = loadBatchYields();
        const k = (fullName || '').toLowerCase().trim();
        if (ml > 0) m[k] = ml; else delete m[k];
        try { localStorage.setItem(BATCH_YIELD_KEY, JSON.stringify(m)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    function loadBatchModes() {
        try { return JSON.parse(localStorage.getItem(BATCH_MODE_KEY)) || {}; } catch { return {}; }
    }
    function getBatchMode(fullName) {
        return loadBatchModes()[(fullName || '').toLowerCase().trim()] || 'drink';
    }
    function setBatchMode(fullName, mode) {
        const m = loadBatchModes();
        m[(fullName || '').toLowerCase().trim()] = mode;
        try { localStorage.setItem(BATCH_MODE_KEY, JSON.stringify(m)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    function loadBatchSizes() {
        try { return JSON.parse(localStorage.getItem(BATCH_SIZE_KEY)) || {}; } catch { return {}; }
    }
    function getBatchSize(fullName) {
        const stored = loadBatchSizes()[(fullName || '').toLowerCase().trim()];
        if (stored) return stored;
        return BATCH_BOTTLE_ML;
    }
    function setBatchSize(fullName, ml) {
        const m = loadBatchSizes();
        m[(fullName || '').toLowerCase().trim()] = ml;
        try { localStorage.setItem(BATCH_SIZE_KEY, JSON.stringify(m)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    function loadIngBottles() {
        try { return JSON.parse(localStorage.getItem(ING_BOTTLE_KEY)) || {}; } catch { return {}; }
    }
    function getIngBottleSize(name, cat) {
        const key = (name || '').toLowerCase().trim();
        const m = loadIngBottles();
        if (m[key]) return m[key];
        // The caller's own category wins — a MIXER row is a mixer whether or
        // not it is on the shelf. Shelf names are matched without case, since
        // "Ginger Beer" in a spec and "Ginger beer" on the shelf are one bottle.
        if (cat) return isTopCat(cat) ? FIZZ_BOTTLE_ML : 700;
        const sh = shelfLookup(name);
        return (sh && isTopCat(sh.category)) ? FIZZ_BOTTLE_ML : 700;
    }
    function setIngBottleSize(name, ml) {
        const m = loadIngBottles();
        m[(name || '').toLowerCase().trim()] = ml;
        try { localStorage.setItem(ING_BOTTLE_KEY, JSON.stringify(m)); } catch {}
        if (typeof scheduleSettingsPush === 'function') scheduleSettingsPush();
    }
    // Only things that COME in a bottle get a bottle count; in-house stuff shows ml.

    // Renders the per-bottle recipe + shopping totals for a linked batch task.
    function buildBatchCard(wrap, rowEl, cat, taskIdx) {
        const task = opsData[cat][taskIdx];
        // Look up the SUB-BATCH row ("Cocktail — Section"), not the parent cocktail.
        // The parent only holds batch references (e.g. "Spirit Batch 60ml"), which
        // tells you nothing about what actually goes in the bottle.
        const specName = task.linkedSection
            ? `${task.linkedSpec} — ${task.linkedSection}`
            : task.linkedSpec;
        const ings = (recipeVault[specName] || []).filter(i => !isDashCat(i.color) && !isToppedRow(i));
        wrap.innerHTML = '';
        if (!ings.length) {
            wrap.innerHTML = `<div class="batch-card-note">${vaultLive ? 'No ingredients found for this batch.' : "Can't reach the Codex — pull to refresh."}</div>`;
            return;
        }
        const perDrinkTotal = ings.reduce((s, i) => s + (i.amount || 0), 0);
        if (perDrinkTotal <= 0) {
            wrap.innerHTML = `<div class="batch-card-note">Batch has no measurable amounts.</div>`;
            return;
        }
        const bottleML = task.bottleML || getBatchSize(specName);
        // In 'bottle' mode the stored amounts ARE the bottle recipe — no scaling.
        const mode = getBatchMode(specName);
        const factor = (mode === 'bottle') ? 1 : (bottleML / perDrinkTotal);
        const qty = task.qty || 1;

        let html = `<div class="batch-card-label">PER BOTTLE (${bottleML}ml)</div>`;
        ings.forEach(i => {
            const per = Math.round((i.amount || 0) * factor);
            html += `<div class="batch-card-row"><span class="bc-name">${i.name}</span><span class="bc-amt ${i.color}">${per}ml</span></div>`;
        });

        if (qty > 1) {
            html += `<div class="batch-card-label" style="margin-top:12px;">YOU NEED (${qty} bottles)</div>`;
            ings.forEach(i => {
                const total = Math.round((i.amount || 0) * factor * qty);
                let val;
                if (BOTTLED_CATS.includes(i.color)) {
                    // Bottled goods: show bottle-equivalents only (decimal), tap to set size
                    const size = getIngBottleSize(i.name);
                    const bottles = (total / size).toFixed(1).replace(/\.0$/, '');
                    val = `<span class="bc-bottles" data-ing="${(i.name || '').replace(/"/g, '&quot;')}">${bottles} bottle${bottles === '1' ? '' : 's'}</span>`;
                } else {
                    // In-house stuff (syrup/juice/puree) isn't bottled — show ml
                    val = `${total}ml`;
                }
                html += `<div class="batch-card-row"><span class="bc-name">${i.name}</span><span class="bc-amt">${val}</span></div>`;
            });
        }
        wrap.innerHTML = html;

        wrap.querySelectorAll('.bc-bottles').forEach(el => {
            el.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const ingName = el.getAttribute('data-ing');
                triggerHaptic('light');
                openSelectModal(`${ingName.toUpperCase()} BOTTLE SIZE`, [
                    { label: '500 ml', value: 500 },
                    { label: '700 ml', value: 700 },
                    { label: '1000 ml (1L)', value: 1000 },
                    { label: '1500 ml', value: 1500 }
                ], (ml) => {
                    setIngBottleSize(ingName, parseInt(ml));
                    buildBatchCard(wrap, rowEl, cat, taskIdx);
                }, {
                    placeholder: 'Custom size in ml…',
                    btnLabel: 'SET',
                    onSubmit: (v) => {
                        const ml = parseInt(v);
                        if (ml > 0) { setIngBottleSize(ingName, ml); buildBatchCard(wrap, rowEl, cat, taskIdx); }
                    }
                });
            });
        });
    }

    window.renderOpsList = function() {
        // Floating add — the list add button sits below the fold on long lists
        const fab = document.getElementById('ops-fab');
        if (fab) fab.classList.toggle('hidden', !document.getElementById('ops-module')?.classList.contains('active'));
        const container = document.getElementById('ops-list-container');
        if (!container) return;
        container.innerHTML = '';

        // Progress follows the board you actually work: every PREP task, plus the
        // UPKEEP that is due now or was done today. Upkeep that is not due for
        // three weeks is not tonight's job, so it stays out of the denominator —
        // but one completed today stays in, or finishing it would shrink the
        // total instead of moving the bar.
        let totalDaily = 0;
        let completedDaily = 0;
        (opsData.prep || []).forEach(t => {
            totalDaily++;
            if (isPrepTaskDone(t)) completedDaily++;
        });
        (opsData.periodic || []).forEach(t => {
            const due = isUpkeepDue(t), today = wasDoneToday(t);
            if (!due && !today) return;
            totalDaily++;
            if (today && !due) completedDaily++;
        });
        // Nothing outstanding is a good state, not 0%. An empty board reads as
        // nothing to do, a finished one as done — neither shows a bare zero.
        const progressPercent = totalDaily === 0 ? 100 : Math.round((completedDaily / totalDaily) * 100);
        const allClear = totalDaily === 0;
        const allDone  = totalDaily > 0 && completedDaily >= totalDaily;
        
        refreshUpkeepPill();
        const countEl = document.getElementById('ops-progress-count');
        // The dotted underline is the invitation to clear — it only shows up when
        // there is actually something on the board to clear.
        countEl?.classList.toggle('can-clear', (opsData.prep || []).length > 0);
        const fillEl = document.getElementById('ops-progress-fill');
        if (countEl) countEl.innerText = allClear ? 'NOTHING TO DO'
                                      : allDone  ? 'ALL DONE'
                                      : `${completedDaily}/${totalDaily} (${progressPercent}%)`;
        if (fillEl) {
            fillEl.style.width = `${progressPercent}%`;
            fillEl.classList.toggle('done', allClear || allDone);
        }

        const tasks = opsData[activeOpsCategory] || [];
        const isNumberedSop = activeOpsCategory === 'opening' || activeOpsCategory === 'closing';
        const isPrep = activeOpsCategory === 'prep';
        const isPeriodic = activeOpsCategory === 'periodic';
        const isRestock = activeOpsCategory === 'restock';
        const isDraggable = (isNumberedSop || isPrep) && !isRestock;  // PREP draggable for urgency; SOPs draggable for order
        const DAY_MS = 1000 * 60 * 60 * 24;

        // PERIODIC auto-uncheck: any completed task now past its interval rejoins the active list.
        // lastCompleted is preserved so history ("Last: Jun 24") survives.
        if (isPeriodic) {
            tasks.forEach(t => {
                if (t.completed && t.lastCompleted) {
                    const interval = t.intervalDays || 30;
                    const daysSince = Math.floor((Date.now() - t.lastCompleted) / DAY_MS);
                    if (daysSince >= interval) t.completed = false;
                }
            });
            saveOps();
        }

        let sortedTasks = [];
        if (isNumberedSop) {
            sortedTasks = [...tasks].map((t, i) => ({...t, originalIndex: i}));
        } else if (isRestock) {
            // Running list grouped by where you fetch it from; collected sinks
            const locRank = (t) => (t.loc === 'K3' ? 1 : 0);
            sortedTasks = [...tasks].map((t, i) => ({...t, originalIndex: i}))
                                      .sort((a, b) => {
                                          if (a.completed !== b.completed) return a.completed ? 1 : -1;
                                          if (locRank(a) !== locRank(b)) return locRank(a) - locRank(b);
                                          return (a.text || '').localeCompare(b.text || '');
                                      });
        } else if (isPrep) {
            // Shared batches: two cocktails using an identically-named section
            // (e.g. "Passion+Lem") are the same bottle — collapse to one task.
            const seenSection = new Map();
            for (let i = tasks.length - 1; i >= 0; i--) {
                const t = tasks[i];
                if (!t.linkedSection) continue;
                const key = t.linkedSection.toLowerCase().trim();
                if (/^(spirit|juice|espresso)\s*batch$|^mocktail$|^cream$/.test(key)) continue;  // generic names aren't shared
                if (seenSection.has(key)) {
                    const keep = seenSection.get(key);
                    keep.qty = Math.max(keep.qty || 1, t.qty || 1);
                    tasks.splice(i, 1);
                } else {
                    seenSection.set(key, t);
                }
            }
            // PREP: grouped — BATCHES first, then MISE; within each group completed sinks, uncompleted keep drag order
            const groupRank = (t) => (t.kind === 'mise' ? 1 : 0);
            sortedTasks = [...tasks].map((t, i) => ({...t, originalIndex: i}))
                                      .sort((a, b) => {
                                          if (groupRank(a) !== groupRank(b)) return groupRank(a) - groupRank(b);
                                          // Within batches, keep each linked section contiguous.
                                          const ga = prepGroupOf(a), gb = prepGroupOf(b);
                                          if (ga !== gb) {
                                              const ra = prepGroupRank(ga), rb = prepGroupRank(gb);
                                              if (ra !== rb) return ra - rb;
                                              return ga.localeCompare(gb);
                                          }
                                          // While settling, keep the order you were just looking at.
                                          const fz = frozenPos();
                                          if (fz) {
                                              const pa = fz.get(a.originalIndex), pb = fz.get(b.originalIndex);
                                              if (pa !== undefined && pb !== undefined) return pa - pb;
                                              if (pa !== undefined) return -1;
                                              if (pb !== undefined) return 1;
                                          }
                                          if (a.completed !== b.completed) return a.completed ? 1 : -1;
                                          // Urgent beats everything else in the group
                                          if (!!a.urgent !== !!b.urgent) return a.urgent ? -1 : 1;
                                          // BATCHES: most bottles first — that's the biggest job.
                                          // MISE keeps whatever order you dragged it into.
                                          if (a.kind !== 'mise' && b.kind !== 'mise') {
                                              return (b.qty || 1) - (a.qty || 1);
                                          }
                                          return 0;
                                      });
            lastPrepOrder = sortedTasks.map(t => t.originalIndex);
        } else {
            // PERIODIC: uncompleted by days-until-due ascending (most overdue first), completed sink to bottom
            sortedTasks = [...tasks].map((t, i) => ({...t, originalIndex: i}))
                                      .sort((a, b) => {
                                          if (a.completed !== b.completed) return a.completed ? 1 : -1;
                                          const dueA = (a.intervalDays || 30) - (a.lastCompleted ? Math.floor((Date.now() - a.lastCompleted) / DAY_MS) : -99999);
                                          const dueB = (b.intervalDays || 30) - (b.lastCompleted ? Math.floor((Date.now() - b.lastCompleted) / DAY_MS) : -99999);
                                          return dueA - dueB;
                                      });
        }

        if (sortedTasks.length === 0) {
            const emptyMsg = {
                opening: ['No opening tasks yet.', 'Add the steps you run at the start of every shift.'],
                closing: ['No closing tasks yet.', 'Add the steps you run at the end of every shift.'],
                prep:    ['Nothing to prep.', 'Tap ＋ ADD TASK to add a batch or a mise job.'],
                periodic:['No upkeep tasks yet.', 'Add recurring jobs like deep cleans, with how often they’re due.'],
                restock: ['Nothing to restock.', 'Add what ran out, or mark an ingredient out of stock on the Shelf.']
            }[activeOpsCategory] || ['No tasks yet.', 'Tap ＋ ADD TASK below to begin.'];
            container.innerHTML = `<div class="empty-state"><p>${emptyMsg[0]}</p><span>${emptyMsg[1]}</span></div>`;
            return;
        }

        const formatDate = (ts) => {
            const d = new Date(ts);
            return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        };

        // Re-render just one task's subtask block in place (no full repaint, keeps row expanded + scroll)
        function rerenderSubtasks(rowEl, cat, taskIdx) {
            const task = opsData[cat][taskIdx];
            const subWrap = rowEl.querySelector('.ops-subtasks');
            if (!subWrap) return;
            buildSubtaskBlock(subWrap, rowEl, cat, taskIdx);
            // update badge count
            const badge = rowEl.querySelector('.ops-subtask-badge .count');
            const total = (task.subtasks || []).length;
            const done = (task.subtasks || []).filter(s => s.done).length;
            if (badge) badge.innerText = `${done}/${total}`;
            if (total === 0) { const b = rowEl.querySelector('.ops-subtask-badge'); if (b) b.remove(); }
        }

        // Build the interactive subtask list inside a wrapper
        function buildSubtaskBlock(subWrap, rowEl, cat, taskIdx) {
            const task = opsData[cat][taskIdx];
            subWrap.innerHTML = '';
            (task.subtasks || []).forEach((sub, sIdx) => {
                const sRow = document.createElement('div');
                sRow.className = `ops-subtask-row ${sub.done ? 'done' : ''}`;
                // Steps are numbered for you — strip any "1." the user typed themselves
                const cleanText = (sub.text || '').replace(/^\s*\d+[.)]\s*/, '');
                sRow.innerHTML = `
                    <div class="ops-subtask-check ${sub.done ? 'done' : ''}">${sub.done ? '✓' : ''}</div>
                    <span class="ops-subtask-num">${sIdx + 1}.</span>
                    <span class="ops-subtask-text">${cleanText.replace(/</g,'&lt;')}</span>
                    <span class="ops-subtask-edit">✎</span>
                    <span class="ops-subtask-del">×</span>
                `;
                // tick subtask -> roll-up
                sRow.querySelector('.ops-subtask-check').addEventListener('click', (e) => {
                    e.stopPropagation();
                    triggerHaptic('light');
                    const wasDone = task.subtasks[sIdx].done;
                    const wasParentDone = !!task.completed;
                    task.subtasks[sIdx].done = !wasDone;
                    const allDone = task.subtasks.length > 0 && task.subtasks.every(s => s.done);
                    if (allDone) { task.completed = true; if (isPeriodic || isPrep) task.lastCompleted = Date.now(); }
                    else if (task.completed) { task.completed = false; }
                    saveOps();
                    // Only rebuild the whole list when the PARENT state flipped —
                    // otherwise ticking a step collapsed the row you were working in.
                    if (!!task.completed !== wasParentDone) renderOpsList();
                    else rerenderSubtasks(rowEl, cat, taskIdx);
                });
                // edit subtask inline (tap text OR the pencil)
                const startSubEdit = (e) => {
                    e.stopPropagation();
                    const span = sRow.querySelector('.ops-subtask-text');
                    if (!span) return;
                    const input = document.createElement('input');
                    input.type = 'text'; input.className = 'ops-subtask-input';
                    input.value = (task.subtasks[sIdx].text || '').replace(/^\s*\d+[.)]\s*/, '');
                    span.replaceWith(input); input.focus(); input.select();
                    let done = false;
                    const commit = () => {
                        if (done) return;
                        done = true;
                        const v = input.value.trim();
                        if (v) task.subtasks[sIdx].text = v;
                        saveOps();
                        rerenderSubtasks(rowEl, cat, taskIdx);
                    };
                    input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } });
                    input.addEventListener('blur', commit);
                };
                sRow.querySelector('.ops-subtask-text').addEventListener('click', startSubEdit);
                sRow.querySelector('.ops-subtask-edit').addEventListener('click', startSubEdit);
                // delete subtask
                sRow.querySelector('.ops-subtask-del').addEventListener('click', (e) => {
                    e.stopPropagation();
                    triggerHaptic('light');
                    task.subtasks.splice(sIdx, 1);
                    saveOps();
                    rerenderSubtasks(rowEl, cat, taskIdx);
                });
                subWrap.appendChild(sRow);
            });
            // + add step — SOPs only (OPEN/CLOSE). Prep batches and upkeep don't use sub-steps.
            if (cat !== 'opening' && cat !== 'closing') return;
            const addLine = document.createElement('div');
            addLine.className = 'ops-subtask-add';
            addLine.innerHTML = `＋ add step`;
            addLine.addEventListener('click', (e) => {
                e.stopPropagation();
                const input = document.createElement('input');
                input.type = 'text'; input.className = 'ops-subtask-input'; input.placeholder = 'New step…';
                addLine.replaceWith(input); input.focus();
                // Guard against a double-add: committing removes the input from the
                // DOM, which fires blur — so Enter would commit, then blur would
                // commit the same text again.
                let committed = false;
                const commit = (reopen) => {
                    if (committed) return;
                    committed = true;
                    const v = input.value.trim().replace(/^\s*\d+[.)]\s*/, '');
                    input.value = '';
                    if (v) {
                        if (!task.subtasks) task.subtasks = [];
                        task.subtasks.push({ text: v, done: false });
                        // adding an undone subtask un-completes a rolled-up parent
                        if (task.completed && !task.subtasks.every(s => s.done)) task.completed = false;
                        saveOps();
                    }
                    rerenderSubtasks(rowEl, cat, taskIdx);
                    if (v && reopen) {
                        // immediately reopen a fresh add input
                        const newAdd = rowEl.querySelector('.ops-subtask-add');
                        if (newAdd) newAdd.click();
                    }
                };
                input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); commit(true); } });
                input.addEventListener('blur', () => commit(false));
            });
            subWrap.appendChild(addLine);
        }

        // Ring for multi-bottle PREP batches: fill = made/needed, so a half-done
        // batch is visible at a glance rather than looking untouched.
        function buildBatchRing(t) {
            const need = t.qty || 1;
            const made = Math.min(t.made || 0, need);
            const C = 88;
            const done = t.completed || made >= need;
            const dash = done ? C : (made / need) * C;
            const color = done ? '#6FBF8B' : (made > 0 ? '#C8A97E' : 'rgba(255,255,255,0.15)');
            const glyph = done
                ? '<span style="color:#6FBF8B;">✓</span>'
                : `<span style="color:${made > 0 ? '#C8A97E' : '#888'};">${made}</span>`;
            return `<div class="ops-ring batch-ring"><svg width="34" height="34"><circle class="track" cx="17" cy="17" r="14"/><circle cx="17" cy="17" r="14" stroke="${color}" fill="none" stroke-width="3" stroke-linecap="round" stroke-dasharray="${dash} ${C}"/></svg><div class="ops-ring-inner">${glyph}</div></div>`;
        }

        // Ring builder for UPKEEP rows: fill = elapsed/interval. C = 2πr ≈ 88 at r=14.
        function buildRing(taskObj) {
            const interval = taskObj.intervalDays || 30;
            const C = 88;
            let dash = 0, color = 'rgba(200,169,126,0.5)', glyph = '';
            if (taskObj.completed) {
                dash = C; color = '#6FBF8B'; glyph = '<span style="color:#6FBF8B;">✓</span>';
            } else if (taskObj.lastCompleted) {
                const daysSince = Math.floor((Date.now() - taskObj.lastCompleted) / DAY_MS);
                const daysUntilDue = interval - daysSince;
                dash = Math.min(C, Math.max(0, (daysSince / interval) * C));
                if (daysUntilDue < 0) { dash = C; color = '#d97c8e'; glyph = '<span style="color:#d97c8e;">!</span>'; }
                else if (daysUntilDue <= 3) { color = '#E5B15D'; }
            }
            return `<div class="ops-ring"><svg width="34" height="34"><circle class="track" cx="17" cy="17" r="14"/><circle cx="17" cy="17" r="14" stroke="${color}" fill="none" stroke-width="3" stroke-linecap="round" stroke-dasharray="${dash} ${C}"/></svg><div class="ops-ring-inner">${glyph}</div></div>`;
        }

        // Countdown block for UPKEEP rows
        function buildCountdown(taskObj) {
            const interval = taskObj.intervalDays || 30;
            // Never done — nothing to count from, so just state the cadence.
            if (!taskObj.lastCompleted) {
                return `<div class="ops-count ok"><div class="num">${interval}d</div><div class="lbl">EVERY</div></div>`;
            }
            const daysSince = Math.floor((Date.now() - taskObj.lastCompleted) / DAY_MS);
            const due = interval - daysSince;
            if (due < 0) {
                return `<div class="ops-count overdue"><div class="num">−${Math.abs(due)}d</div><div class="lbl">OVERDUE</div></div>`;
            }
            // A ticked upkeep task is exactly the case where you want to know when
            // it comes back — it un-ticks itself the moment the interval elapses.
            // The green ring already says it is done, so the date earns its space
            // better as the next due date than as the last completed one.
            const dueDate = formatDate(taskObj.lastCompleted + interval * DAY_MS).toUpperCase();
            const cls = taskObj.completed ? 'done' : (due <= 3 ? 'soon' : 'ok');
            return `<div class="ops-count ${cls}"><div class="num">${due === 0 ? 'TODAY' : due + 'd'}</div><div class="lbl">${due === 0 ? 'DUE' : 'DUE ' + dueDate}</div></div>`;
        }

        let lastPrepGroup = null;  // section header tracker for the PREP loop

        // PREP section headers double as drop targets so you can drag a task
        // into a section even when it's empty.
        //
        // Sections used to hide their tail behind a +N MORE. A board whose only
        // job is to not lose work should never be the thing that loses it, so
        // every task is on screen and a long night just scrolls.
        function makePrepHeader(label, members) {
            const header = document.createElement('div');
            header.className = 'ops-prep-section grp-' + label.toLowerCase().replace(/[^a-z]+/g, '-');
            header.innerHTML = `<span class="grp-name">${label}</span><span class="grp-count">${(members || []).length}</span>`;
            return header;
        }

        sortedTasks.forEach((taskObj, displayIndex) => {
            // PREP section headers: BATCHES / MISE, emitted at group boundaries
            if (isRestock && !taskObj.completed) {
                const grp = taskObj.loc === 'K3' ? 'K3 · DRY STORAGE' : 'K2 · BIG FRIDGE';
                if (grp !== lastPrepGroup) {
                    const h = document.createElement('div');
                    h.className = 'ops-prep-section';
                    h.innerText = grp;
                    container.appendChild(h);
                    lastPrepGroup = grp;
                }
            }
            if (isPrep) {
                const grp = prepGroupOf(taskObj);
                if (grp !== lastPrepGroup) {
                    const members = sortedTasks.filter(t => prepGroupOf(t) === grp);
                    container.appendChild(makePrepHeader(grp, members));
                    lastPrepGroup = grp;
                }
            }

            const subCount = (taskObj.subtasks || []).length;
            const subDone = (taskObj.subtasks || []).filter(s => s.done).length;
            const hasSubtasks = subCount > 0;
            const isLinked = !!(taskObj.linkedSpec && taskObj.linkedSection);
            const isBatchKind = isPrep && taskObj.kind !== 'mise';
            const row = document.createElement('div');
            let rowClasses = `ops-row ${taskObj.completed ? 'completed' : ''}`;
            if (isPeriodic || isRestock) rowClasses += ' ops-cycling';
            if (isLinked) rowClasses += ' ops-row-linked';
            if (isPrep) rowClasses += ' sec-' + prepGroupOf(taskObj).toLowerCase().replace(/[^a-z]+/g, '-');
            if (taskObj.urgent && !taskObj.completed) rowClasses += ' ops-row-urgent';
            row.className = rowClasses;
            if (taskObj.taskId) row.setAttribute('data-task-id', taskObj.taskId);
            // Armed only for the duration of a touch on the row (see the hold
            // handler below). A permanently draggable row swallows long-press
            // inside child inputs, so paste never appears.
            row.setAttribute('draggable', 'false');
            
            let html = '';
            if (isPrep && !taskObj.completed) {
                html += `<div class="ops-swipe-bg"><span class="sw-done">✓ ALL MADE</span><span class="sw-urgent">URGENT ●</span></div>`;
            }
            html += `<div class="ops-row-main">`;
            
            if (isNumberedSop) {
                html += `<div class="ops-number">${displayIndex + 1}</div>`;
            } else if (isPeriodic) {
                html += buildRing(taskObj);
            } else if (isPrep && taskObj.kind !== 'mise' && (taskObj.qty || 1) > 1) {
                html += buildBatchRing(taskObj);
            } else {
                html += `<div class="ops-checkbox"></div>`;
            }
            
            let labelHtml = '';
            if (taskObj.urgent && !taskObj.completed) labelHtml += `<span class="urgent-dot" aria-label="Urgent">●</span>`;
            if (isLinked) {
                labelHtml += `<span class="ops-link-glyph">🔗</span>`;
            }
            labelHtml += isPrep ? prepRowLabel(taskObj) : taskObj.text;
            
            if (isPrep && isLinked && taskObj.lastCompleted) {
                labelHtml += `<div class="ops-time-tag">Last batched: ${formatDate(taskObj.lastCompleted)}</div>`;
            }
            
            html += `<span class="ops-text" style="flex:1;">${labelHtml}</span>`;
            
            // PREP batch rows: qty chip (always visible, doubles as the batch marker)
            if (isBatchKind && !taskObj.completed) {
                const made = taskObj.made || 0, need = taskObj.qty || 1;
                const pState = taskObj.completed || made >= need ? 'done' : (made > 0 ? 'part' : 'none');
                html += `<span class="ops-qty-chip prog-${pState}" data-qty="${need}">${made}/${need}</span>`;
            }
            if (hasSubtasks && isNumberedSop) {
                html += `<span class="ops-subtask-badge"><span class="chevron">⌄</span><span class="count">${subDone}/${subCount}</span></span>`;
            }
            if (isPeriodic) {
                html += buildCountdown(taskObj);
            }
            if (isRestock) {
                html += `<button class="restock-loc" aria-label="Location">${taskObj.loc || 'K2'}</button>`;
            }
            html += `<button class="row-more" aria-label="Task actions">⋯</button>`;
            html += `</div>`;
            html += `<div class="ops-subtasks"></div>`;
            if (isPeriodic) {
                html += `<div class="ops-history"></div>`;
            }
            if (isPrep && isLinked) {
                html += `<div class="ops-batch-card"></div>`;
            }
            row.innerHTML = html;

            // populate subtask block (always — empty block just shows "+ add step" when expanded)
            buildSubtaskBlock(row.querySelector('.ops-subtasks'), row, activeOpsCategory, taskObj.originalIndex);

            // linked prep rows get the per-bottle batch card
            const batchWrap = row.querySelector('.ops-batch-card');
            if (batchWrap) buildBatchCard(batchWrap, row, activeOpsCategory, taskObj.originalIndex);

            // badge toggles expansion
            const badgeEl = row.querySelector('.ops-subtask-badge');
            if (badgeEl) {
                badgeEl.addEventListener('click', (e) => {
                    e.stopPropagation();
                    triggerHaptic('light');
                    row.classList.toggle('expanded');
                });
            }

            const checkTarget = isNumberedSop ? row.querySelector('.ops-number')
                              : (isPeriodic || row.querySelector('.batch-ring')) ? row.querySelector('.ops-ring')
                              : row.querySelector('.ops-checkbox');
            if (checkTarget) {
                checkTarget.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const task = opsData[activeOpsCategory][taskObj.originalIndex];
                    // Batches are counted, not ticked — one tap = one bottle made,
                    // so a half-finished batch reads honestly on the board.
                    if (isPrep && taskObj.kind !== 'mise' && (task.qty || 1) > 1 && !task.completed) {
                        triggerHaptic('light');
                        freezeRowOrder();
                        task.made = Math.min((task.made || 0) + 1, task.qty || 1);
                        if (task.made >= (task.qty || 1)) {
                            task.completed = true;
                            task.lastCompleted = Date.now();
                            task.urgent = false;
                        }
                        saveOps();
                        renderOpsList();
                        return;
                    }
                    // Already logged? Tapping again should record ANOTHER cleaning,
                    // not force an untick-then-tick dance.
                    if (isPeriodic && task.completed) {
                        triggerHaptic('medium');
                        openLogDoneModal(activeOpsCategory, taskObj.originalIndex);
                        return;
                    }
                    triggerHaptic('light');
                    // Snapshot so an accidental tap is one tap to undo
                    const snapshot = JSON.parse(JSON.stringify({
                        completed: task.completed, lastCompleted: task.lastCompleted || null,
                        log: task.log || [], subtasks: task.subtasks || []
                    }));
                    const undoTick = () => {
                        task.completed = snapshot.completed;
                        task.lastCompleted = snapshot.lastCompleted;
                        task.log = snapshot.log;
                        task.subtasks = snapshot.subtasks;
                        saveOps();
                        renderOpsList();
                    };
                    const isNowComplete = !task.completed;
                    if (isPrep) freezeRowOrder();
                    task.completed = isNowComplete;
                    // manual completion also marks all subtasks done; unchecking clears them
                    if (Array.isArray(task.subtasks)) task.subtasks.forEach(s => s.done = isNowComplete);
                    if (isPrep && isNowComplete) {
                        task.lastCompleted = Date.now();
                        task.urgent = false;   // the emergency is over
                        task.made = task.qty || 1;
                    }
                    if (isPrep && !isNowComplete) task.made = 0;
                    if (isPeriodic) {
                        // MANUAL tick pushes to the log; MANUAL untick pops it (accidental-tap safety).
                        // Render-time auto-uncheck (task come due again) never touches the log.
                        if (!task.log) task.log = [];
                        if (isNowComplete) {
                            task.lastCompleted = Date.now();
                            task.log.push({ ts: task.lastCompleted, by: getDeviceName() || '' });
                            if (task.log.length > 20) task.log.shift();
                        } else {
                            task.log.pop();
                            task.lastCompleted = task.log.length ? task.log[task.log.length - 1].ts : null;
                        }
                    }
                    saveOps();
                    renderOpsList();
                    if (isPeriodic) showToast(isNowComplete ? 'Logged as done' : 'Marked not done', undoTick);
                });
            }

            // PREP batch rows: qty chip → inline − N + stepper (auto-collapses)

            // UPKEEP history block (rendered collapsed; shown when row expands)
            if (isPeriodic) {
                const histWrap = row.querySelector('.ops-history');
                if (histWrap) {
                    const buildHistory = (visibleCount) => {
                        const task = opsData[activeOpsCategory][taskObj.originalIndex];
                        const log = (task.log || []).slice().reverse();  // newest first
                        const interval = task.intervalDays || 30;
                        histWrap.innerHTML = '';
                        if (log.length === 0) {
                            histWrap.innerHTML = `<div class="ops-hist-cadence">EVERY <b>${interval}d</b> · no history yet</div>`;
                            return;
                        }
                        // real average gap (needs >= 2 entries)
                        let cadence = `EVERY <b>${interval}d</b>`;
                        if (log.length >= 2) {
                            let gaps = [];
                            for (let i = 0; i < log.length - 1; i++) gaps.push((log[i].ts - log[i + 1].ts) / DAY_MS);
                            const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
                            const avgCls = avg > interval * 1.2 ? ' style="color: var(--due-amber, #E5B15D);"' : '';
                            cadence += ` · REAL AVG <b${avgCls}>${avg.toFixed(1)}d</b>`;
                        }
                        let html = `<div class="ops-hist-cadence">${cadence}</div>`;
                        const shown = log.slice(0, visibleCount);
                        shown.forEach((entry, i) => {
                            const older = log[i + 1];
                            let gap = '';
                            if (older) {
                                const g = Math.round((entry.ts - older.ts) / DAY_MS);
                                const long = g > interval * 1.3;
                                gap = `<span class="ops-hist-gap${long ? ' long' : ''}">+${g}d</span>`;
                            }
                            const who = entry.by ? `<span class="ops-hist-by">${String(entry.by).replace(/</g,'&lt;')}</span>` : '';
                            html += `<div class="ops-hist-row" data-ts="${entry.ts}"><span class="ops-hist-check">✓</span><span class="ops-hist-date">${formatDate(entry.ts)}</span>${gap}${who}<button class="ops-hist-del" aria-label="Remove this entry">✕</button></div>`;
                        });
                        if (log.length > visibleCount) {
                            html += `<div class="ops-hist-older">${shown.length} OF ${log.length} · <span data-more="1">OLDER</span></div>`;
                        } else if (log.length > 4) {
                            html += `<div class="ops-hist-older">${log.length} OF ${log.length}</div>`;
                        }
                        histWrap.innerHTML = html;
                        // Remove a wrong entry — mis-taps happen, and the log is the
                        // record everyone else relies on.
                        histWrap.querySelectorAll('.ops-hist-del').forEach(btn => {
                            btn.addEventListener('click', (ev) => {
                                ev.stopPropagation();
                                triggerHaptic('medium');
                                const ts = parseFloat(btn.closest('.ops-hist-row').getAttribute('data-ts'));
                                const t = opsData[activeOpsCategory][taskObj.originalIndex];
                                const removed = (t.log || []).find(e => e.ts === ts);
                                t.log = (t.log || []).filter(e => e.ts !== ts);
                                t.lastCompleted = t.log.length ? t.log[t.log.length - 1].ts : null;
                                if (!t.log.length) t.completed = false;
                                saveOps();
                                renderOpsList();
                                showToast('Entry removed', () => {
                                    if (!t.log) t.log = [];
                                    if (removed) t.log.push(removed);
                                    t.log.sort((a, b) => a.ts - b.ts);
                                    t.lastCompleted = t.log.length ? t.log[t.log.length - 1].ts : null;
                                    if (t.log.length) t.completed = true;
                                    saveOps();
                                    renderOpsList();
                                });
                            });
                        });
                        const more = histWrap.querySelector('[data-more]');
                        if (more) more.addEventListener('click', (ev) => {
                            ev.stopPropagation();
                            triggerHaptic('light');
                            buildHistory(visibleCount + 4);
                        });
                    };
                    buildHistory(4);
                }
            }

            row.querySelector('.ops-text').addEventListener('click', (e) => {
                e.stopPropagation();
                // Linked PREP item — tap expands the per-bottle batch card in place.
                // (Long-press → View Spec still jumps to the Codex.)
                if (isLinked && isPrep) {
                    triggerHaptic('light');
                    row.classList.toggle('expanded');
                    return;
                }
                triggerHaptic('light');
                row.classList.toggle('expanded');
            });

            if (isDraggable) {
                // Pointer-based drag. HTML5 drag has no lift, no drop preview and
                // no auto-scroll on touch — this moves the row with your finger,
                // parts the list to show where it lands, and scrolls near edges.
                let gripPending = false, dragging = false, grabDY = 0, lastY = 0;
                let holdOK = false, holdTimer = null;   // drag must be held before it arms
                const HOLD_MS = 220;
                let gap = null, autoScroll = null, sx = 0, sy = 0, rafId = null;
                const scroller = document.getElementById('scroll-area') || document.scrollingElement;

                const begin = (y) => {
                    dragging = true;
                    triggerHaptic('medium');
                    // Stop the browser claiming the gesture for scrolling — without
                    // this it fires pointercancel the moment you move vertically,
                    // which is why the row highlighted but never moved.
                    row.style.touchAction = 'none';
                    document.body.classList.add('dragging-lock');
                    const r = row.getBoundingClientRect();
                    grabDY = y - r.top;
                    gap = document.createElement('div');
                    gap.className = 'ops-drop-gap';
                    gap.style.height = r.height + 'px';
                    row.parentNode.insertBefore(gap, row);
                    row.style.width = r.width + 'px';
                    row.style.left = r.left + 'px';
                    row.style.top = r.top + 'px';
                    row.classList.add('dragging');
                    document.body.appendChild(row);
                    container.classList.add('drag-active');
                    lastY = y;
                    autoScroll = setInterval(() => {
                        const pad = 90, vh = window.innerHeight;
                        let d = 0;
                        if (lastY < pad) d = -Math.ceil((pad - lastY) / 6);
                        else if (lastY > vh - pad) d = Math.ceil((lastY - (vh - pad)) / 6);
                        if (d && scroller) { scroller.scrollTop += d; move(lastY); }
                    }, 16);
                };

                const applyMove = () => {
                    rafId = null;
                    if (!dragging || !gap) return;
                    const y = lastY;
                    // Read every rect BEFORE writing the dragged row's position.
                    // Interleaving reads and writes forced a synchronous layout
                    // on each pointermove, which is what made the drag lag.
                    const others = [...container.querySelectorAll('.ops-row')];
                    let target = null;
                    for (const r of others) {
                        const b = r.getBoundingClientRect();
                        if (y < b.top + b.height / 2) { target = r; break; }
                    }
                    if (target) { if (gap.nextSibling !== target) container.insertBefore(gap, target); }
                    else if (container.lastElementChild !== gap) container.appendChild(gap);
                    row.style.top = (y - grabDY) + 'px';
                };
                const move = (y) => {
                    lastY = y;
                    if (rafId === null) rafId = requestAnimationFrame(applyMove);
                };

                const finish = (commit) => {
                    clearInterval(autoScroll);
                    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
                    row.style.touchAction = '';
                    document.body.classList.remove('dragging-lock');
                    container.classList.remove('drag-active');
                    row.classList.remove('dragging');
                    row.style.width = row.style.left = row.style.top = '';
                    if (gap) { gap.parentNode.insertBefore(row, gap); gap.remove(); gap = null; }
                    dragging = false;
                    if (!commit) { renderOpsList(); return; }

                    const arr = opsData[activeOpsCategory];
                    // Which section did it land under?
                    let header = null;
                    for (const el of container.children) {
                        if (el === row) break;
                        if (el.classList.contains('ops-prep-section')) header = el.innerText;
                    }
                    const item = arr.splice(taskObj.originalIndex, 1)[0];
                    if (!item) { renderOpsList(); return; }

                    // Position from the DOM neighbours, mapped back to the array
                    const domRows = [...container.querySelectorAll('.ops-row')];
                    const at = domRows.indexOf(row);
                    const idxOf = (el) => {
                        if (!el) return -1;
                        const id = el.getAttribute('data-task-id');
                        return arr.findIndex(x => x.taskId === id);
                    };
                    const bi = idxOf(domRows[at - 1]);
                    const ai = idxOf(domRows[at + 1]);
                    const target = bi > -1 ? bi + 1 : (ai > -1 ? ai : arr.length);
                    arr.splice(Math.max(0, Math.min(target, arr.length)), 0, item);

                    if (isPrep && header) {
                        const wantKind = /MISE/i.test(header) ? 'mise' : 'batch';
                        if (item.kind !== wantKind) {
                            item.kind = wantKind;
                            if (wantKind === 'batch' && !item.qty) item.qty = 1;
                            rememberPrepKind(item.text, wantKind);
                        }
                    }
                    // Midpoint ordering so simultaneous drags elsewhere don't collide
                    const pos = arr.indexOf(item);
                    const before = pos > 0 ? (arr[pos - 1].orderIndex || 0) : 0;
                    const after = pos < arr.length - 1 ? (arr[pos + 1].orderIndex || before + 2000) : before + 2000;
                    item.orderIndex = (before + after) / 2;
                    saveOps();
                    renderOpsList();
                };

                const onMove = (e) => {
                    if (dragging) { e.preventDefault(); move(e.clientY); return; }
                    if (!gripPending) return;
                    if (Math.hypot(e.clientX - sx, e.clientY - sy) >= 8) {
                        // Moved before the hold completed — treat it as a slip or
                        // a scroll and give up on the drag entirely.
                        if (!holdOK) { gripPending = false; clearHold(); return; }
                        gripPending = false;
                        e.preventDefault();
                        blockNextClick();
                        // Capture now, not on pointerdown — capturing early
                        // interferes with the button's click and would cost us
                        // the actions menu.
                        try { row.setPointerCapture(e.pointerId); } catch {}
                        begin(e.clientY);
                    }
                };
                const detach = () => {
                    document.removeEventListener('pointermove', onMove);
                    document.removeEventListener('pointerup', onUp);
                    document.removeEventListener('pointercancel', onCancel);
                };
                const clearHold = () => {
                    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
                    holdOK = false;
                    row.classList.remove('drag-armed');
                };
                const onUp = () => { gripPending = false; clearHold(); if (dragging) finish(true); detach(); };
                const onCancel = () => { gripPending = false; clearHold(); if (dragging) finish(false); detach(); };

                // The ⋯ button is the drag grip. touch-action must be committed
                // BEFORE the gesture starts — applying it inside begin() was
                // always too late, because Chrome decides the touch is a scroll
                // and cancels the pointer. A small fixed target the browser never
                // needs for scrolling is the one thing that works reliably, and
                // the ⋯ is already there, so it costs no row width.
                const grip = row.querySelector('.row-more');
                let clickBlock = null;
                // A drag that started on the grip must not also fire its click.
                // Capture-phase on the same node runs before the bubble handler
                // that opens the actions menu.
                const blockNextClick = () => {
                    if (!grip || clickBlock) return;
                    const release = () => { grip.removeEventListener('click', clickBlock, true); clickBlock = null; };
                    clickBlock = (ev) => { ev.preventDefault(); ev.stopPropagation(); release(); };
                    grip.addEventListener('click', clickBlock, true);
                    // If no click ever lands (pointercancel), don't leave a
                    // listener behind to swallow the next real tap.
                    setTimeout(() => { if (clickBlock) release(); }, 500);
                };
                if (grip) {
                    grip.style.touchAction = 'none';
                    grip.addEventListener('pointerdown', (e) => {
                        // No preventDefault here — that would kill the tap.
                        sx = e.clientX; sy = e.clientY;
                        gripPending = true;
                        clearHold();
                        holdTimer = setTimeout(() => {
                            holdOK = true;
                            row.classList.add('drag-armed');   // tells you it is ready
                            triggerHaptic('medium');
                        }, HOLD_MS);
                        document.addEventListener('pointermove', onMove, { passive: false });
                        document.addEventListener('pointerup', onUp);
                        document.addEventListener('pointercancel', onCancel);
                    });
                }
            }

            const openTaskActions = () => {
                    triggerHaptic('medium');
                    
                    const actions = [];
                    if (isLinked) actions.push({ label: 'View spec', value: 'view-spec' });
                    if (isPeriodic) actions.push({ label: 'Set frequency', value: 'set-freq' });
                    if (isPeriodic) actions.push({ label: 'Log a cleaning', value: 'log-done' });
                    if (isPrep && taskObj.kind !== 'mise') {
                        // "How many" is the chip, "all made" is swipe-right — no menu duplicates.
                        if ((taskObj.made || 0) > 0) actions.push({ label: 'Reset progress', value: 'reset-made' });
                    }
                    if (isPrep) actions.push({ label: 'Add to Restock', value: 'to-restock' });
                    if (isPrep) actions.push({ label: taskObj.kind === 'mise' ? 'Move to batches' : 'Move to mise', value: 'move-kind' });
                    if (isPrep && isLinked) actions.push({ label: 'Batch bottle size', value: 'batch-size' });
                    const noun = isRestock ? 'Item' : (isNumberedSop ? 'Step' : 'Task');
                    actions.push({ label: `Edit ${noun}`, value: 'edit' });
                    actions.push({ label: `Delete ${noun}`, value: 'delete' });
                    
                    openSelectModal(isRestock ? 'ITEM ACTIONS' : 'TASK ACTIONS', actions, (val) => {
                        if (val === 'delete') {
                            const cat = activeOpsCategory;
                            const idx = taskObj.originalIndex;
                            const removed = JSON.parse(JSON.stringify(opsData[cat][idx]));
                            opsData[cat].splice(idx, 1);
                            saveOps();
                            renderOpsList();
                            showToast(`Deleted "${removed.text}"`, () => {
                                opsData[cat].splice(Math.min(idx, opsData[cat].length), 0, removed);
                                saveOps();
                                renderOpsList();
                            });
                        } else if (val === 'batch-size') {
                            setTimeout(() => {
                                openSelectModal('BATCH BOTTLE SIZE', [
                                    { label: '500 ml', value: 500 },
                                    { label: '700 ml (standard)', value: 700 },
                                    { label: '1000 ml (1L)', value: 1000 },
                                    { label: '1500 ml', value: 1500 }
                                ], (ml) => {
                                    opsData[activeOpsCategory][taskObj.originalIndex].bottleML = parseInt(ml);
                                    saveOps();
                                    renderOpsList();
                                }, {
                                    placeholder: 'Custom size in ml…',
                                    btnLabel: 'SET',
                                    onSubmit: (v) => {
                                        const ml = parseInt(v);
                                        if (ml > 0) {
                                            opsData[activeOpsCategory][taskObj.originalIndex].bottleML = ml;
                                            saveOps();
                                            renderOpsList();
                                        }
                                    }
                                });
                            }, 350);
                        } else if (val === 'set-qty') {
                            setTimeout(() => {
                                const t = opsData[activeOpsCategory][taskObj.originalIndex];
                                openNumberModal('HOW MANY NEEDED', t.qty || 1, 'bottles', (n) => {
                                    t.qty = Math.max(1, Math.round(n));
                                    if ((t.made || 0) > t.qty) t.made = t.qty;
                                    t.completed = (t.made || 0) >= t.qty;
                                    saveOps(); renderOpsList();
                                });
                            }, 350);
                        } else if (val === 'all-made') {
                            const t = opsData[activeOpsCategory][taskObj.originalIndex];
                            t.made = t.qty || 1;
                            t.completed = true;
                            t.lastCompleted = Date.now();
                            t.urgent = false;
                            saveOps(); renderOpsList();
                            showToast('Marked all made');
                        } else if (val === 'reset-made') {
                            const t = opsData[activeOpsCategory][taskObj.originalIndex];
                            t.made = 0;
                            t.completed = false;
                            saveOps(); renderOpsList();
                            showToast('Progress reset');
                        } else if (val === 'urgent') {
                            const t = opsData[activeOpsCategory][taskObj.originalIndex];
                            t.urgent = !t.urgent;
                            saveOps();
                            renderOpsList();
                            showToast(t.urgent ? 'Marked urgent' : 'Urgent cleared');

                        } else if (val === 'to-restock') {
                            setTimeout(() => openRestockPicker(activeOpsCategory, taskObj.originalIndex), 350);
                        } else if (val === 'move-kind') {
                            const t = opsData[activeOpsCategory][taskObj.originalIndex];
                            t.kind = t.kind === 'mise' ? 'batch' : 'mise';
                            if (t.kind === 'batch' && !t.qty) t.qty = 1;
                            rememberPrepKind(t.text, t.kind);   // learn the correction
                            saveOps();
                            renderOpsList();
                        } else if (val === 'edit') {
                            setTimeout(() => {
                                openSelectModal(`EDIT ${noun.toUpperCase()}`, [], null, {
                                    placeholder: `Edit ${noun.toLowerCase()}…`,
                                    btnLabel: 'SAVE',
                                    prefill: opsData[activeOpsCategory][taskObj.originalIndex].text,
                                    onSubmit: (newText) => {
                                        const t = newText.trim();
                                        if (!t) return;
                                        opsData[activeOpsCategory][taskObj.originalIndex].text = t;
                                        saveOps();
                                        renderOpsList();
                                    }
                                });
                            }, 350);
                        } else if (val === 'view-spec') {
                            const codexTab = document.querySelector('.nav-tab[data-target="codex-module"]');
                            if (codexTab) codexTab.click();
                            setTimeout(() => {
                                const items = document.querySelectorAll('#managed-vault-list .vault-item');
                                items.forEach(item => {
                                    const title = item.querySelector('.cocktail-title');
                                    if (title && title.innerText === taskObj.linkedSpec) {
                                        item.classList.add('expanded');
                                        item.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                    }
                                });
                            }, 100);
                        } else if (val === 'log-done') {
                            setTimeout(() => openLogDoneModal(activeOpsCategory, taskObj.originalIndex), 350);
                        } else if (val === 'set-freq') {
                            setTimeout(() => {
                                openSelectModal('FREQUENCY', [
                                    { label: 'Every 7 days', value: 7 },
                                    { label: 'Every 14 days', value: 14 },
                                    { label: 'Every 30 days', value: 30 },
                                    { label: 'Every 60 days', value: 60 },
                                    { label: 'Every 90 days', value: 90 }
                                ], (days) => {
                                    opsData[activeOpsCategory][taskObj.originalIndex].intervalDays = parseInt(days);
                                    saveOps();
                                    renderOpsList();
                                }, {
                                    placeholder: 'Custom days…',
                                    btnLabel: 'SET',
                                    onSubmit: (val) => {
                                        const days = parseInt(val);
                                        if (!isNaN(days) && days > 0) {
                                            opsData[activeOpsCategory][taskObj.originalIndex].intervalDays = days;
                                            saveOps();
                                            renderOpsList();
                                        }
                                    }
                                });
                            }, 350);
                        }
                    });
            };
            const locBtn = row.querySelector('.restock-loc');
            if (locBtn) locBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                triggerHaptic('light');
                const t = opsData[activeOpsCategory][taskObj.originalIndex];
                t.loc = (t.loc === 'K3') ? 'K2' : 'K3';
                saveOps();
                renderOpsList();
            });
            // Chip = the target, ring = progress. Keeps the two numbers separate
            // without burying the common edit in a menu.
            // Tap the chip to adjust the target inline with ± — no modal, no
            // keyboard. The made count stays visible on the ring meanwhile.
            const progChip = row.querySelector('.ops-qty-chip');
            if (progChip) progChip.addEventListener('click', (e) => {
                e.stopPropagation();
                if (progChip.classList.contains('stepping')) return;
                triggerHaptic('light');
                const t = opsData[activeOpsCategory][taskObj.originalIndex];
                const original = progChip.innerHTML;
                const origClass = progChip.className;
                progChip.classList.add('stepping');
                progChip.innerHTML = `<button class="qc-btn" data-d="-1">−</button><span class="qc-n">${t.qty || 1}</span><button class="qc-btn" data-d="1">+</button>`;

                let closeTimer = null;
                const collapse = () => {
                    clearTimeout(closeTimer);
                    document.removeEventListener('pointerdown', outside, true);
                    progChip.className = origClass;
                    progChip.innerHTML = original;
                    renderOpsList();   // re-scale the ring to the new target
                };
                const arm = () => { clearTimeout(closeTimer); closeTimer = setTimeout(collapse, 2000); };
                const outside = (ev) => { if (!progChip.contains(ev.target)) collapse(); };

                progChip.querySelectorAll('.qc-btn').forEach(b => {
                    b.addEventListener('click', (ev) => {
                        ev.stopPropagation();
                        triggerHaptic('light');
                        const d = parseInt(b.getAttribute('data-d'));
                        t.qty = Math.min(99, Math.max(1, (t.qty || 1) + d));
                        if ((t.made || 0) > t.qty) t.made = t.qty;
                        t.completed = (t.made || 0) >= t.qty;
                        progChip.querySelector('.qc-n').innerText = t.qty;
                        saveOps();
                        arm();
                    });
                });
                document.addEventListener('pointerdown', outside, true);
                arm();
            });

            const moreBtn = row.querySelector('.row-more');
            if (moreBtn) moreBtn.addEventListener('click', (e) => { e.stopPropagation(); openTaskActions(); });

            // Swipe right = finish the whole job; swipe left = toggle urgent.
            // The ring still ticks bottle by bottle. Completed rows don't swipe.
            if (isPrep && !taskObj.completed) {
                const main = row.querySelector('.ops-row-main');
                // The ring and the qty chip must NOT be excluded: on a batch row
                // they occupy the right-hand side, which is exactly where a
                // leftward swipe starts. The ring's hold cancels itself at 10px
                // and the chip's tap is killed by the capture blocker below.
                const NOSWIPE = '.row-more, button, input, textarea, .ops-subtasks, .ops-batch-card';
                let sx = 0, sy = 0, axis = null, dx = 0, armed = null, pid = null, t0 = 0, tLast = 0;

                const setX = (v) => { main.style.transform = v ? `translateX(${v}px)` : ''; };
                const reset = () => {
                    row.classList.add('swipe-return');
                    row.classList.remove('swiping', 'arm-left', 'arm-right');
                    setX(0);
                    setTimeout(() => row.classList.remove('swipe-return'), 420);
                };
                const threshold = () => Math.min(row.offsetWidth * 0.42, 130);

                main.addEventListener('pointerdown', (e) => {
                    if (e.target.closest(NOSWIPE)) return;
                    // Android gesture-nav owns BOTH screen edges for Back.
                    if (e.clientX < 24 || e.clientX > window.innerWidth - 24) return;
                    sx = e.clientX; sy = e.clientY; axis = null; dx = 0; armed = null; pid = e.pointerId;
                    t0 = e.timeStamp;
                });
                main.addEventListener('pointermove', (e) => {
                    if (pid === null || e.pointerId !== pid) return;
                    dx = e.clientX - sx;
                    const dy = e.clientY - sy;
                    if (!axis) {
                        if (Math.hypot(dx, dy) < 16) return;
                        axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
                        if (axis === 'y') { pid = null; return; }
                        row.classList.add('swiping');
                        try { main.setPointerCapture(pid); } catch (err) {}
                    }
                    const t = threshold();
                    const shown = Math.abs(dx) <= t ? dx : Math.sign(dx) * (t + (Math.abs(dx) - t) * 0.18);
                    setX(shown);
                    tLast = e.timeStamp;
                    const next = dx >= t ? 'right' : (dx <= -t ? 'left' : null);
                    if (next !== armed) {
                        armed = next;
                        row.classList.toggle('arm-right', armed === 'right');
                        row.classList.toggle('arm-left', armed === 'left');
                        if (armed) triggerHaptic('medium');
                    }
                });
                const finish = (e) => {
                    if (pid === null || (e && e.pointerId !== pid)) return;
                    // Flick escape: a fast short swipe commits without reaching
                    // the full threshold — you rarely complete the travel in a hurry.
                    let fired = armed;
                    if (!fired && axis === 'x') {
                        const dt = Math.max(1, tLast - t0);
                        if (Math.abs(dx) / dt >= 1.1 && Math.abs(dx) >= 70) fired = dx > 0 ? 'right' : 'left';
                    }
                    pid = null; axis = null; armed = null;
                    if (!fired) { reset(); return; }
                    row.classList.remove('swiping', 'arm-left', 'arm-right');
                    setX(0);
                    const t = opsData[activeOpsCategory][taskObj.originalIndex];
                    if (!t) return;
                    if (fired === 'right') {
                        const prev = { made: t.made || 0, completed: !!t.completed, lastCompleted: t.lastCompleted || null, urgent: !!t.urgent };
                        t.made = t.qty || 1;
                        t.completed = true;
                        t.lastCompleted = Date.now();
                        t.urgent = false;
                        triggerHaptic('heavy');
                        saveOps(); renderOpsList();
                        showToast(`${prev.made > 0 ? 'Finished' : 'Made'} ${t.text}`, () => {
                            const r = opsData[activeOpsCategory][taskObj.originalIndex];
                            if (!r) return;
                            r.made = prev.made; r.completed = prev.completed;
                            r.lastCompleted = prev.lastCompleted; r.urgent = prev.urgent;
                            saveOps(); renderOpsList();
                        });
                    } else {
                        t.urgent = !t.urgent;
                        triggerHaptic('medium');
                        saveOps(); renderOpsList();
                        showToast(t.urgent ? 'Marked urgent' : 'Urgent cleared');
                    }
                };
                main.addEventListener('pointerup', finish);
                main.addEventListener('pointercancel', () => { pid = null; axis = null; armed = null; reset(); });
                // A finished drag must not also register as a tap on .ops-text
                main.addEventListener('click', (e) => {
                    if (Math.abs(dx) > 10) { e.stopPropagation(); e.preventDefault(); dx = 0; }
                }, true);
            }

            container.appendChild(row);
        });

    }

    loadOps();
    dedupePrepTasks();
    renderOpsList();
    ensureDeviceName();
    // Sweep after the pull settles, online or off: sweeping first would only let
    // the sheet hand the old rows straight back.
    pullOpsFromCloud().finally(sweepLastShift);   // local render already happened
    pullSettings();

    // Re-pull when returning to the app, and flush anything unpushed
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            pushOpsToCloud();   // flush anything pending (no-op when nothing changed)
            pullOpsFromCloud();
            pullSettings();
        }
    });
    window.addEventListener('online', () => { pushOpsToCloud(); pullSettings(); });

    // --- LIVE-ISH POLLING ---
    // While OPS is the visible tab, pull every 30s so a tick on someone else's
    // phone shows up without switching away and back. Stops when OPS isn't
    // showing or the app is backgrounded, so it costs nothing the rest of the time.
    let opsPollTimer = null;
    function opsTabVisible() {
        const m = document.getElementById('ops-module');
        return !!m && m.classList.contains('active') && document.visibilityState === 'visible';
    }
    function startOpsPolling() {
        if (opsPollTimer) return;
        opsPollTimer = setInterval(() => {
            if (!opsTabVisible()) { stopOpsPolling(); return; }
            pullOpsFromCloud();
        }, 30000);
    }
    function stopOpsPolling() {
        clearInterval(opsPollTimer);
        opsPollTimer = null;
    }
    // React to tab switches and app focus
    document.querySelectorAll('.nav-tab').forEach(t => {
        t.addEventListener('click', () => {
            setTimeout(() => { opsTabVisible() ? startOpsPolling() : stopOpsPolling(); }, 50);
            // The bench reads the vault, which may not have landed at boot.
            if (t.getAttribute('data-target') === 'lab-module') {
                try { renderClarify(); } catch {}
            }
        });
    });
    document.addEventListener('visibilitychange', () => {
        opsTabVisible() ? startOpsPolling() : stopOpsPolling();
    });
    if (opsTabVisible()) startOpsPolling();

    // PREP and UPKEEP are the board. Opening, Closing and Restock keep their tasks
    // and keep syncing — there is just no way into them from here.
    function setOpsCategory(cat) {
        activeOpsCategory = cat;
        document.querySelectorAll('.ops-pill').forEach(p =>
            p.classList.toggle('active', p.getAttribute('data-val') === cat));
        renderOpsList();
    }
    document.querySelectorAll('.ops-pill').forEach(pill => {
        pill.addEventListener('click', () => {
            triggerHaptic('light');
            setOpsCategory(pill.getAttribute('data-val'));
        });
    });
    document.getElementById('ops-progress-count')?.addEventListener('click', () => {
        triggerHaptic('light');
        openClearBoard();
    });

    // --- PREP ADD SHEET (type-first, suggestions from Codex sub-batches + past entries, qty parsing) ---
    const PREP_HISTORY_KEY = 'codex_prep_history_v1';
    function loadPrepHistory() {
        try { return JSON.parse(localStorage.getItem(PREP_HISTORY_KEY)) || []; } catch { return []; }
    }
    function pushPrepHistory(entry) {
        const all = loadPrepHistory();
        const prev = all.find(e => e.text.toLowerCase() === entry.text.toLowerCase());
        let h = all.filter(e => e.text.toLowerCase() !== entry.text.toLowerCase());
        // Carry the count forward — the picker orders by how often you make a
        // thing, which recency alone never told us.
        h.unshift({ ...entry, lastUsed: Date.now(), uses: ((prev && prev.uses) || 0) + 1 });
        if (h.length > 60) h = h.slice(0, 60);
        try { localStorage.setItem(PREP_HISTORY_KEY, JSON.stringify(h)); } catch {}
    }
    const prepUses = (text) => {
        const e = loadPrepHistory().find(x => x.text.toLowerCase() === (text || '').toLowerCase());
        return (e && e.uses) || 0;
    };

    const BATCH_TEXT_RE = /batch|mix|syrup|infus|cordial|shrub|puree|juice/i;

    // Remembers which section you filed a task under, so next time you type the
    // same name it lands there automatically (overrides keyword guessing).
    const PREP_KIND_KEY = 'codex_prep_kinds_v1';
    function loadPrepKinds() {
        try { return JSON.parse(localStorage.getItem(PREP_KIND_KEY)) || {}; } catch { return {}; }
    }
    function rememberPrepKind(text, kind) {
        const m = loadPrepKinds();
        m[(text || '').toLowerCase().trim()] = kind;
        try { localStorage.setItem(PREP_KIND_KEY, JSON.stringify(m)); } catch {}
    }
    function recallPrepKind(text) {
        return loadPrepKinds()[(text || '').toLowerCase().trim()] || null;
    }

    function commitPrepTask({ text, linkedSpec, linkedSection, qty }) {
        const remembered = recallPrepKind(text);
        const kind = linkedSpec ? 'batch'
                   : remembered ? remembered
                   : (BATCH_TEXT_RE.test(text) ? 'batch' : 'mise');
        const task = { text, completed: false, subtasks: [], kind };
        if (kind === 'batch') task.qty = qty || 1;
        if (linkedSpec) { task.linkedSpec = linkedSpec; task.linkedSection = linkedSection; }
        opsData.prep.push(task);
        saveOps();
        pushPrepHistory({ text, linkedSpec, linkedSection });
        renderOpsList();
    }

    // Android doesn't always shrink the layout viewport for the keyboard, so a
    // bottom-anchored sheet ends up underneath it. Track the visual viewport and
    // lift the sheet by however much the keyboard covers.
    function bindKeyboardLift(sheetEl) {
        const vv = window.visualViewport;
        if (!vv || sheetEl.dataset.kbBound) return;
        sheetEl.dataset.kbBound = '1';
        const apply = () => {
            if (sheetEl.classList.contains('hidden')) return;
            const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
            sheetEl.style.paddingBottom = covered ? `${covered}px` : '';
        };
        vv.addEventListener('resize', apply);
        vv.addEventListener('scroll', apply);
        sheetEl._applyKbLift = apply;
    }

    // Adds to the running restock list. Suggestions come from the Shelf, so the
    // location is already known for anything you've set before.
    function addRestockItem(name, loc) {
        if (!opsData.restock) opsData.restock = [];
        const exists = opsData.restock.some(t => !t.completed && (t.text || '').toLowerCase() === name.toLowerCase());
        if (exists) { showToast(`"${name}" is already on the list`); return; }
        const where = loc || locFor(name);
        opsData.restock.push({ text: name, completed: false, subtasks: [], loc: where });
        saveOps();
        pushPrepHistory({ text: name, restock: true, loc: where });
        renderOpsList();
    }

    // Pick which of a batch's ingredients you're short of. Amounts are the same
    // figures the batch card shows, so you can see what a full make costs you.
    function openRestockPicker(cat, taskIdx) {
        const task = opsData[cat] && opsData[cat][taskIdx];
        if (!task) return;
        const specName = task.linkedSection ? `${task.linkedSpec} — ${task.linkedSection}` : task.linkedSpec;
        const ings = (recipeVault[specName] || []).filter(i => !isToppedRow(i));
        if (!ings.length) { openRestockAddSheet(); return; }   // mise or unlinked → typed add

        const perDrinkTotal = ings.filter(i => !isDashCat(i.color)).reduce((s, i) => s + (i.amount || 0), 0);
        const bottleML = task.bottleML || getBatchSize(specName);
        const mode = getBatchMode(specName);
        const factor = (mode === 'bottle' || perDrinkTotal <= 0) ? 1 : (bottleML / perDrinkTotal);
        const qty = task.qty || 1;

        triggerHaptic();
        document.getElementById('selection-modal-title').innerText = 'ADD TO RESTOCK';
        const list = document.getElementById('selection-modal-list');
        list.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'restock-picker';
        wrap.innerHTML = `<div class="rp-sub">${(specName || '').toUpperCase()} · ×${qty}</div>`;

        const chosen = new Set();
        ings.forEach((ing, i) => {
            const total = Math.round((ing.amount || 0) * factor * qty);
            const bottled = ['amber-glow', 'neon-cyan'].includes(ing.color);
            const size = getIngBottleSize(ing.name);
            const bottles = bottled ? (total / size) : 0;
            const needTxt = bottled ? `${bottles.toFixed(1).replace(/\.0$/, '')} btl` : `${total}ml`;
            const shelf = Object.keys(shelfData || {}).find(k => k.toLowerCase() === ing.name.toLowerCase());
            const outOfStock = shelf && shelfData[shelf].inStock === false;
            const loc = shelf ? locFor(shelf) : 'K2';
            // Pre-tick when it'll eat most of a bottle, or it's already flagged out
            if ((bottled && bottles >= 0.6) || outOfStock) chosen.add(i);
            const row = document.createElement('div');
            row.className = 'rp-row' + (chosen.has(i) ? ' on' : '');
            row.innerHTML = `<div class="rp-tick">${chosen.has(i) ? '✓' : ''}</div>
                <span class="rp-name">${ing.name}</span>
                <span class="rp-need">${needTxt}</span>
                <span class="rp-loc">${loc}</span>`;
            row.addEventListener('click', () => {
                triggerHaptic('light');
                if (chosen.has(i)) chosen.delete(i); else chosen.add(i);
                row.classList.toggle('on', chosen.has(i));
                row.querySelector('.rp-tick').innerText = chosen.has(i) ? '✓' : '';
                wrap.querySelector('.rp-add').innerText = chosen.size ? `ADD ${chosen.size} ITEM${chosen.size > 1 ? 'S' : ''}` : 'ADD';
            });
            row._data = { name: ing.name, loc };
            wrap.appendChild(row);
        });

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        actions.innerHTML = `<button class="btn-secondary">CANCEL</button><button class="btn-primary rp-add">${chosen.size ? `ADD ${chosen.size} ITEM${chosen.size > 1 ? 'S' : ''}` : 'ADD'}</button>`;
        actions.children[0].addEventListener('click', () => { triggerHaptic('light'); closeSelectModal(); });
        actions.children[1].addEventListener('click', () => {
            triggerHaptic('heavy');
            const rows = [...wrap.querySelectorAll('.rp-row')];
            let n = 0;
            [...chosen].forEach(i => { const d = rows[i]._data; if (d) { addRestockItem(d.name, d.loc); n++; } });
            closeSelectModal();
            if (n) showToast(`${n} item${n > 1 ? 's' : ''} added to restock`);
        });
        wrap.appendChild(actions);
        list.appendChild(wrap);
        cancelPendingSheetClose();
        modal.classList.remove('hidden');
        pushSheetState();
    }

    function openRestockAddSheet() {
        let sheet = document.getElementById('restock-add-sheet');
        if (!sheet) {
            document.body.insertAdjacentHTML('beforeend', `
                <div id="restock-add-sheet" class="modal-overlay hidden">
                    <div class="prep-sheet">
                        <div class="prep-sheet-head">
                            <span class="prep-sheet-title">NEED TO RESTOCK</span>
                            <button class="prep-sheet-x">✕</button>
                        </div>
                        <div class="prep-input-row">
                            <input type="text" id="restock-add-input" class="premium-text-input" placeholder="What ran out?" autocomplete="off" style="margin-bottom:0;">
                            <button id="restock-add-save" class="prep-save-btn">ADD</button>
                        </div>
                        <div id="restock-add-sugs"></div>
                    </div>
                </div>`);
            sheet = document.getElementById('restock-add-sheet');
            sheet.addEventListener('click', (e) => { if (e.target === sheet) closeRestockAddSheet(); });
            sheet.querySelector('.prep-sheet-x').addEventListener('click', closeRestockAddSheet);
            const input = document.getElementById('restock-add-input');
            input.addEventListener('input', () => {
                renderRestockSuggestions();
                if (sheet._applyKbLift) sheet._applyKbLift();
            });
            input.addEventListener('keydown', e => { if (e.key === 'Enter') commitRestockTyped(); });
            document.getElementById('restock-add-save').addEventListener('click', () => { triggerHaptic('heavy'); commitRestockTyped(); });
        }
        sheet.classList.remove('hidden');
        pushSheetState();
        bindKeyboardLift(sheet);
        renderRestockSuggestions();
        setTimeout(() => {
            document.getElementById('restock-add-input')?.focus();
            if (sheet._applyKbLift) setTimeout(sheet._applyKbLift, 250);
        }, 300);
    }
    function closeRestockAddSheet() {
        const s = document.getElementById('restock-add-sheet');
        if (s && !s.classList.contains('hidden')) { s.classList.add('hidden'); s.style.paddingBottom = ''; popSheetState(); }
        const i = document.getElementById('restock-add-input');
        if (i) i.value = '';
    }
    function commitRestockTyped() {
        const input = document.getElementById('restock-add-input');
        const name = capitalize((input.value || '').trim());
        if (!name) return;
        const known = Object.keys(shelfData || {}).find(k => k.toLowerCase() === name.toLowerCase());
        const loc = known ? locFor(known) : null;
        const finish = (l) => { addRestockItem(known || name, l); closeRestockAddSheet(); };
        if (loc) finish(loc);
        else {
            closeRestockAddSheet();
            setTimeout(() => openSelectModal('WHERE FROM?', [
                { label: 'K2 · Big fridge', value: 'K2' },
                { label: 'K3 · Dry storage', value: 'K3' }
            ], (l) => addRestockItem(name, l)), 350);
        }
    }
    function renderRestockSuggestions() {
        const wrap = document.getElementById('restock-add-sugs');
        const input = document.getElementById('restock-add-input');
        if (!wrap || !input) return;
        const q = (input.value || '').toLowerCase().trim();
        wrap.innerHTML = '';
        if (!q) {
            // Recents — things you've restocked before, most recent first
            const hist = loadPrepHistory().filter(h => h.restock).slice(0, 3);
            if (!hist.length) return;
            wrap.insertAdjacentHTML('beforeend', '<div class="prep-sug-label">RECENT</div>');
            hist.forEach(h => {
                const el = document.createElement('div');
                el.className = 'prep-sug';
                el.innerHTML = `<span class="prep-sug-text">${h.text}</span><span class="prep-sug-qty">${h.loc || 'K2'}</span>`;
                el.addEventListener('click', () => {
                    triggerHaptic('light');
                    addRestockItem(h.text, h.loc || 'K2');
                    closeRestockAddSheet();
                });
                wrap.appendChild(el);
            });
            return;
        }
        Object.keys(shelfData || {})
            .filter(n => n.toLowerCase().includes(q))
            .sort((a, b) => (a.toLowerCase().startsWith(q) ? 0 : 1) - (b.toLowerCase().startsWith(q) ? 0 : 1) || a.localeCompare(b))
            .slice(0, 5)
            .forEach(n => {
                const loc = locFor(n);
                const el = document.createElement('div');
                el.className = 'prep-sug';
                el.innerHTML = `<span class="prep-sug-text">${n}</span><span class="prep-sug-qty">${loc}</span>`;
                el.addEventListener('click', () => {
                    triggerHaptic('light');
                    addRestockItem(n, loc);
                    closeRestockAddSheet();
                });
                wrap.appendChild(el);
            });
    }

    function openPrepAddSheet() {
        let sheet = document.getElementById('prep-add-sheet');
        if (!sheet) {
            document.body.insertAdjacentHTML('beforeend', `
                <div id="prep-add-sheet" class="modal-overlay hidden">
                    <div class="prep-sheet">
                        <div class="prep-sheet-head">
                            <span class="prep-sheet-title">PREP BOARD</span>
                            <button class="prep-sheet-x">✕</button>
                        </div>
                        <input type="text" id="prep-add-input" class="premium-text-input" placeholder="Filter, or type a mise task…" autocomplete="off" style="margin-bottom: 0;">
                        <div id="prep-add-sugs"></div>
                        <div class="prep-add-foot"><button id="prep-add-commit" class="prep-commit-btn" disabled>PICK SOMETHING</button></div>
                    </div>
                </div>
            `);
            sheet = document.getElementById('prep-add-sheet');
            sheet.addEventListener('click', (e) => { if (e.target === sheet) closePrepAddSheet(); });
            sheet.querySelector('.prep-sheet-x').addEventListener('click', closePrepAddSheet);
            document.getElementById('prep-add-commit').addEventListener('click', () => {
                triggerHaptic('heavy');
                commitPrepPicks();
            });
            const input = document.getElementById('prep-add-input');
            input.addEventListener('input', () => {
                renderPrepSuggestions();
                const s = document.getElementById('prep-add-sheet');
                if (s && s._applyKbLift) s._applyKbLift();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') commitPrepPicks();
            });
        }
        sheet.classList.remove('hidden');
        pushSheetState();
        bindKeyboardLift(sheet);
        prepPicks.clear();
        wipeArmed = false;
        renderPrepSuggestions();
    }

    function closePrepAddSheet() {
        const sheet = document.getElementById('prep-add-sheet');
        if (sheet && !sheet.classList.contains('hidden')) { sheet.classList.add('hidden'); sheet.style.paddingBottom = ''; popSheetState(); }
        const input = document.getElementById('prep-add-input');
        if (input) input.value = '';
        prepPicks.clear();
    }

    function parsePrepInput(raw) {
        const m = (raw || '').match(/^(?:x\s*(\d+)|(\d+)\s*x?)\s+(.*)$/i);
        if (m) return { qty: parseInt(m[1] || m[2]) || 1, query: m[3] || '' };
        return { qty: 1, query: raw || '' };
    }

    // --- PREP PICKER ---
    // The + sheet is a picker, not a search box: every batch in the Codex with a
    // stepper, ordered by how often you make it. Typing filters; anything that
    // matches nothing becomes a mise task. No keyboard needed for a batch.
    const prepPicks = new Map();          // key -> qty staged in this sheet
    let wipeArmed = false;                // blank-slate row needs two taps

    const pickKey = (r) => (r.linkedSpec && r.linkedSection)
        ? `${r.linkedSpec} — ${r.linkedSection}` : r.text;

    // What is already on the board, so a pick bumps instead of duplicating.
    function prepOnBoard() {
        const m = new Map();
        (opsData.prep || []).forEach(t => {
            const k = (t.linkedSpec && t.linkedSection) ? `${t.linkedSpec} — ${t.linkedSection}` : t.text;
            m.set(k, t);
        });
        return m;
    }

    function prepPickerRows() {
        const rows = [];
        const seen = new Set();
        Object.keys(recipeVault || {}).forEach(full => {
            if (!full.includes(' — ')) return;
            const i = full.lastIndexOf(' — ');
            const spec = full.slice(0, i), section = full.slice(i + 3);
            if (!isBatchSection(section)) return;
            if (isHiddenSpec(spec)) return;              // off menu, off the picker
            const text = isStandaloneName(full) ? section : full;
            rows.push({ text, linkedSpec: spec, linkedSection: section,
                        group: section.toUpperCase().trim(), uses: prepUses(text) });
            seen.add(text.toLowerCase());
        });
        // Mise and anything hand-typed before — these exist only in history.
        loadPrepHistory().forEach(h => {
            if (seen.has(h.text.toLowerCase())) return;
            if (h.linkedSpec && h.linkedSection) return;
            seen.add(h.text.toLowerCase());
            rows.push({ text: h.text, group: 'MISE', uses: h.uses || 0 });
        });
        return rows;
    }

    function renderPrepSuggestions() {
        const wrap = document.getElementById('prep-add-sugs');
        const input = document.getElementById('prep-add-input');
        if (!wrap || !input) return;
        const q = input.value.trim().toLowerCase();
        const onBoard = prepOnBoard();
        wrap.innerHTML = '';

        const rows = prepPickerRows()
            .filter(r => !q || r.text.toLowerCase().includes(q))
            .sort((a, b) => (b.uses - a.uses) || a.text.localeCompare(b.text));

        const groups = new Map();
        rows.forEach(r => {
            if (!groups.has(r.group)) groups.set(r.group, []);
            groups.get(r.group).push(r);
        });

        [...groups.keys()]
            .sort((a, b) => prepGroupRank(a) - prepGroupRank(b) || a.localeCompare(b))
            .forEach(g => {
                const h = document.createElement('div');
                h.className = 'pick-grp grp-' + g.toLowerCase().replace(/[^a-z]+/g, '-');
                h.textContent = g;
                wrap.appendChild(h);
                groups.get(g).forEach(r => wrap.appendChild(buildPickRow(r, onBoard)));
            });

        if (!rows.length) {
            const none = document.createElement('div');
            none.className = 'pick-none';
            none.textContent = q ? 'No batch matches that.' : 'Nothing in the Codex yet.';
            wrap.appendChild(none);
        }
        // Blank slate. Last row, under everything, and only when there is a board
        // to wipe — hidden while filtering so you cannot hit it reaching for a result.
        const live = (opsData.prep || []).length;
        if (!q && live) {
            const wipe = document.createElement('div');
            wipe.className = 'pick-wipe' + (wipeArmed ? ' armed' : '');
            wipe.innerHTML = `<span>${wipeArmed ? 'Tap again to clear everything' : 'Clear the board'}</span>`
                           + `<span class="wipe-n">${live}</span>`;
            wipe.addEventListener('click', () => {
                if (!wipeArmed) { wipeArmed = true; triggerHaptic('medium'); renderPrepSuggestions(); return; }
                triggerHaptic('heavy');
                wipeArmed = false;
                prepPicks.clear();
                clearPrep(() => true);
                closePrepAddSheet();
            });
            wrap.appendChild(wipe);
        } else if (wipeArmed) wipeArmed = false;
        syncPrepCommit();
    }

    function buildPickRow(r, onBoard) {
        const key = pickKey(r);
        const existing = onBoard.get(key);
        const base = existing ? (existing.qty || 1) : 0;
        const n = prepPicks.has(key) ? prepPicks.get(key) : base;
        const row = document.createElement('div');
        const going = existing && n === 0;
        row.className = 'pick-row' + (existing ? ' on-board' : '') + (n > base ? ' picked' : '') + (going ? ' going' : '');
        row.innerHTML = `<span class="pick-name">${r.text}`
            + (going ? '<i class="pick-tag">removing</i>' : existing ? '<i class="pick-tag">on board</i>' : '')
            + `</span>`
            + `<span class="pick-step"><button class="pick-minus" aria-label="less">−</button>`
            + `<span class="pick-n">${n}</span>`
            + `<button class="pick-plus" aria-label="more">＋</button></span>`;
        const bump = (d) => {
            triggerHaptic('light');
            const cur = prepPicks.has(key) ? prepPicks.get(key) : base;
            const next = Math.max(0, cur + d);
            if (next === base) prepPicks.delete(key); else prepPicks.set(key, next);
            renderPrepSuggestions();
        };
        row.querySelector('.pick-minus').addEventListener('click', (e) => { e.stopPropagation(); bump(-1); });
        row.querySelector('.pick-plus').addEventListener('click', (e) => { e.stopPropagation(); bump(1); });
        return row;
    }

    function stagedPicks() {
        const onBoard = prepOnBoard();
        const out = [];
        prepPicks.forEach((qty, key) => {
            const existing = onBoard.get(key);
            const base = existing ? (existing.qty || 1) : 0;
            if (qty === base) return;
            out.push({ key, qty, existing });
        });
        return out;
    }

    function syncPrepCommit() {
        const btn = document.getElementById('prep-add-commit');
        const input = document.getElementById('prep-add-input');
        if (!btn || !input) return;
        const staged = stagedPicks();
        const typed = input.value.trim();
        const noMatch = typed && !prepPickerRows().some(r => r.text.toLowerCase().includes(typed.toLowerCase()));
        if (!staged.length && noMatch) {
            btn.disabled = false;
            btn.innerText = `ADD "${capitalize(typed)}" AS MISE`;
            return;
        }
        // Three different things can be staged at once; name each honestly, and
        // never let a removal hide inside the word "add".
        const rm  = staged.filter(x => x.existing && x.qty === 0).length;
        const chg = staged.filter(x => x.existing && x.qty > 0).length;
        const add = staged.length - rm - chg;
        btn.disabled = staged.length === 0;
        btn.innerText = staged.length
            ? [add ? `ADD ${add}` : '', chg ? `CHANGE ${chg}` : '', rm ? `REMOVE ${rm}` : '']
                .filter(Boolean).join('  \u00b7  ')
            : 'NOTHING CHANGED';
    }

    function commitPrepPicks() {
        const staged = stagedPicks();
        const input = document.getElementById('prep-add-input');
        const typed = (input && input.value.trim()) || '';
        if (!staged.length) {
            if (!typed) return;
            commitPrepTask({ text: capitalize(typed), qty: 1 });   // a mise one-off
            closePrepAddSheet();
            return;
        }
        const rows = prepPickerRows();
        const removing = new Set();
        staged.forEach(({ key, qty, existing }) => {
            if (existing && qty === 0) { removing.add(existing); return; }   // stepped to zero = off the board
            if (existing) {                    // bump, never a second row
                existing.qty = qty;
                if (qty > (existing.made || 0)) existing.completed = false;
                pushPrepHistory({ text: existing.text, linkedSpec: existing.linkedSpec, linkedSection: existing.linkedSection });
                return;
            }
            const r = rows.find(x => pickKey(x) === key);
            if (!r) return;
            commitPrepTask({ text: r.text, linkedSpec: r.linkedSpec, linkedSection: r.linkedSection, qty });
        });
        if (removing.size) opsData.prep = (opsData.prep || []).filter(t => !removing.has(t));
        saveOps();
        renderOpsList();
        closePrepAddSheet();
        const added = staged.length - removing.size;
        showToast([added ? `Updated ${added}` : '', removing.size ? `removed ${removing.size}` : '']
            .filter(Boolean).join(', '));
    }

        document.getElementById('ops-fab')?.addEventListener('click', () => {
        triggerHaptic('light');
        document.getElementById('ops-add-btn')?.click();
    });
    document.querySelectorAll('.nav-tab').forEach(t => t.addEventListener('click', () => {
        setTimeout(() => {
            const fab = document.getElementById('ops-fab');
            if (fab) fab.classList.toggle('hidden', !document.getElementById('ops-module')?.classList.contains('active'));
            // The save bar belongs to the builder, so it stays on CODEX. The
            // builder itself is left open, half-typed spec and all.
            const bar = document.getElementById('builder-save-bar');
            const building = document.getElementById('admin-parser-ui')?.classList.contains('open');
            if (bar) bar.classList.toggle('hidden',
                !building || !document.getElementById('codex-module')?.classList.contains('active'));
        }, 30);
    }));

    const opsAddBtn = document.getElementById('ops-add-btn');
    if (opsAddBtn) {
        opsAddBtn.addEventListener('click', () => {
            triggerHaptic('light');
            
            // PREP: dedicated add-sheet — type-first with live suggestions + history + qty parsing
            if (activeOpsCategory === 'prep') {
                openPrepAddSheet();
                return;
            }

            // RESTOCK: type-first with shelf suggestions; location auto-fills from
            // the shelf when we know it, otherwise it asks once.
            if (activeOpsCategory === 'restock') {
                openRestockAddSheet();
                return;
            }

            // PERIODIC: type name, then pick frequency
            if (activeOpsCategory === 'periodic') {
                openSelectModal('NEW UPKEEP TASK', [], null, {
                    placeholder: 'Task name (e.g. Deep clean well)…',
                    btnLabel: 'NEXT',
                    onSubmit: (val) => {
                        const taskText = val.trim();
                        if (!taskText) return;
                        setTimeout(() => {
                            openSelectModal('FREQUENCY', [
                                { label: 'Every 7 days', value: 7 },
                                { label: 'Every 14 days', value: 14 },
                                { label: 'Every 30 days', value: 30 },
                                { label: 'Every 60 days', value: 60 },
                                { label: 'Every 90 days', value: 90 }
                            ], (days) => {
                                opsData.periodic.push({ text: taskText, completed: false, subtasks: [], intervalDays: parseInt(days), lastCompleted: null });
                                saveOps();
                                renderOpsList();
                            }, {
                                placeholder: 'Custom days…',
                                btnLabel: 'ADD',
                                onSubmit: (d) => {
                                    const days = parseInt(d) || 30;
                                    opsData.periodic.push({ text: taskText, completed: false, subtasks: [], intervalDays: days, lastCompleted: null });
                                    saveOps();
                                    renderOpsList();
                                }
                            });
                        }, 350);
                    }
                });
                return;
            }
            
            const addNoun = (activeOpsCategory === 'opening' || activeOpsCategory === 'closing') ? 'STEP' : 'TASK';
            openSelectModal(`NEW ${addNoun}`, [], null, {
                placeholder: addNoun === 'STEP' ? 'Describe the step…' : 'What needs doing?',
                btnLabel: 'ADD',
                onSubmit: (val) => {
                    opsData[activeOpsCategory].push({ text: val, completed: false, subtasks: [] });
                    saveOps();
                    renderOpsList();
                }
            });
        });
    }

    // --- NAV & LOCK LOGIC ---
    const tabs = document.querySelectorAll('.nav-tab');
    const modules = document.querySelectorAll('.module');

    tabs.forEach(tab => {
        tab.addEventListener('click', (e) => {
            triggerHaptic('light');
            const targetEl = e.currentTarget;
            tabs.forEach(t => t.classList.remove('active'));
            modules.forEach(m => m.classList.remove('active'));
            targetEl.classList.add('active');
            const moduleTarget = document.getElementById(targetEl.getAttribute('data-target'));
            if (moduleTarget) moduleTarget.classList.add('active');
            const scrollArea = document.getElementById('scroll-area');
            if (scrollArea) scrollArea.scrollTop = 0;
        });
    });

    });
