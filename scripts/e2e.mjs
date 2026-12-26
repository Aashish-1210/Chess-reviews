// End-to-end check against the built site using the real engine in a real browser.
import { chromium, firefox, webkit } from 'playwright';
const out = process.argv[2];
const base = process.argv[3];
const browsers = { chromium, firefox, webkit };
const which = (process.argv[4] || 'chromium').split(',');
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); console.log('  ok:', m); };
for (const name of which) {
  console.log(name);
  const browser = await browsers[name].launch({ executablePath: process.env[name.toUpperCase() + '_BIN'] || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__audio = 0;
    for (const method of ['createBufferSource', 'createOscillator']) {
      const original = AudioContext.prototype[method];
      AudioContext.prototype[method] = function (...args) { window.__audio++; return original.apply(this, args); };
    }
  });
  await page.goto(base);
  await page.click('#analyse');
  assert(await page.locator('.error').textContent() === 'Paste a PGN first.', 'empty PGN is rejected');
  await page.fill('textarea', '1. e4 e5 2. Ke3 Ke5');
  await page.click('#analyse');
  assert(await page.locator('.error').isVisible(), 'illegal PGN is rejected: ' + await page.locator('.error').textContent());
  await page.click('#sample');
  const t0 = Date.now();
  await page.click('#analyse');
  await page.waitForSelector('#progress');
  await page.screenshot({ path: `${out}/${name}-progress.png` });
  // Analysis updates arrive many times a second. They mustn't restart the coach or its bubble.
  await page.evaluate(() => { window.__bubble = document.querySelector('#coach-bubble > *'); window.__moodAtStart = document.getElementById('coach').dataset.mood; });
  await page.waitForFunction(() => parseFloat(document.querySelector('.progress-fill')?.style.width) > 10 || !document.querySelector('#progress'));
  assert(await page.evaluate(() => document.getElementById('progress') === null || document.querySelector('#coach-bubble > *') === window.__bubble), 'analysis updates leave the coach alone');
  assert(await page.evaluate(() => window.__moodAtStart) === 'thinking', 'the coach is thinking during analysis');
  await page.waitForSelector('#progress', { state: 'detached', timeout: 300000 });
  console.log('  analysed in', (Date.now() - t0) / 1000, 's');
  const labels = await page.$$eval('#moves .move', (els) => els.map((e) => `${e.textContent.replace(/^[^A-Za-z]+/, '')}:${e.querySelector('.badge')?.dataset.label}`));
  console.log('  ', labels.join(' '));
  console.log('   accuracy', await page.textContent('[data-acc=w]'), await page.textContent('[data-acc=b]'));
  assert(labels.length === 33 && labels.every((l) => !l.endsWith('undefined')), 'all 33 moves labelled');

  // The replayed board: after 1. e4 a white pawn is on e4.
  await page.click('[data-ply="1"]');
  await page.waitForTimeout(300);
  const pieces = () => page.$$eval('cg-board piece', (e) => e.filter((x) => !x.classList.contains('ghost')).length);
  assert(await pieces() === 32, '32 pieces after move 1');
  await page.keyboard.press('End');
  await page.waitForTimeout(300);
  assert(await page.locator('#move-card').textContent().then((t) => t.includes('Rd8#')), 'End jumps to last move');
  assert(await page.locator('#best').isDisabled(), 'Best move disabled at checkmate');
  await page.screenshot({ path: `${out}/${name}-final.png` });

  // Best-move button on a normal position
  await page.click('[data-ply="10"]');
  await page.waitForTimeout(250);
  const fenPieces = await pieces();
  await page.click('#best');
  await page.waitForSelector('#line-card');
  await page.waitForTimeout(250);
  assert(await page.locator('cg-auto-pieces, .cg-shapes, svg.cg-custom-svgs').count() > 0 && await page.locator('.cg-shapes line').count() === 1, 'an arrow is drawn');
  const arrow1 = await page.locator('.cg-shapes line').getAttribute('x2');
  const chips = await page.$$eval('[data-line-ply]', (e) => e.map((x) => x.textContent));
  console.log('   line:', chips.join(' '));
  assert(chips.length >= 2, 'line has several future moves');
  await page.screenshot({ path: `${out}/${name}-best.png` });
  await page.click('#next');
  await page.waitForTimeout(250);
  assert(await page.locator('.chip.current').textContent() === chips[0], 'next plays the first line move');
  assert(await page.locator('.cg-shapes line').getAttribute('x2') !== arrow1, 'arrow moves to next line move');
  await page.screenshot({ path: `${out}/${name}-line.png` });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  assert(await page.locator('.chip.current').textContent() === chips[1], 'arrow key steps line');
  await page.click('#prev'); await page.click('#prev');
  await page.waitForTimeout(250);
  assert(await pieces() === fenPieces, 'stepping back restores the position');
  await page.click('#best');
  await page.waitForTimeout(250);
  assert(await page.locator('#move-card').isVisible() && await page.locator('.cg-shapes line').count() === 0, 'back to game clears arrow');
  assert(await page.locator('.move.current').getAttribute('data-ply') === '10', 'returns to same move');

  // A better move for a non-best played move: 18... b5 is a mistake in the sample.
  const weak = await page.$$eval('#moves .move', (els) => els.findIndex((m) => ['mistake', 'inaccuracy'].includes(m.querySelector('.badge')?.dataset.label)) + 1);
  await page.click(`[data-ply="${weak}"]`);
  await page.waitForTimeout(200);
  const piecesAfterWeak = await pieces();
  await page.click('#show-better');
  await page.waitForTimeout(250);
  assert((await page.locator('#line-card').textContent()).includes('Instead of'), 'show-better opens line from before the move');
  assert(await page.locator('.cg-shapes line').count() === 1 && await pieces() >= piecesAfterWeak, 'show-better draws the arrow');
  await page.click('#best');
  await page.waitForTimeout(200);
  assert(await page.locator('.move.current').getAttribute('data-ply') === String(weak), 'returns to the played move');

  // Move list keeps the current move in view
  await page.keyboard.press('End');
  await page.waitForTimeout(150);
  const visible = await page.evaluate(() => { const l = document.querySelector('#moves').getBoundingClientRect(), c = document.querySelector('#moves .current').getBoundingClientRect(); return c.top >= l.top - 1 && c.bottom <= l.bottom + 1; });
  assert(visible, 'current move scrolled into view');

  // The coach reacts to what's on the board.
  const mood = () => page.getAttribute('#coach', 'data-mood');
  assert(await page.locator('#pawn svg').isVisible(), 'the pawn coach is on screen');
  const coachBox = await page.locator('#coach').boundingBox();
  const movesBox = await page.locator('#moves').boundingBox();
  assert(coachBox.y < movesBox.y, 'the coach sits above the moves');
  const moodAt = async (label, side) => { const p = (await page.$$eval('#moves .move', (els, label) => els.filter((m) => m.querySelector('.badge')?.dataset.label === label).map((m) => m.dataset.ply), label))[0]; await page.click(`[data-ply="${p}"]`); return mood(); };
  assert(await moodAt('brilliant') === 'cheer', 'the coach cheers a brilliant move');
  assert(await moodAt('great') === 'cheer', 'the coach cheers a great move');
  assert(await moodAt('mistake') === 'worried', 'the coach worries at a mistake');
  assert(await moodAt('best') === 'nod', 'the coach nods at a best move');
  assert((await page.textContent('#coach-bubble')).includes('best move'), "the coach's bubble tells you about the move");

  // Features: opening names and book moves
  await page.keyboard.press('Home');
  await page.click('[data-ply="4"]');
  const openingName = await page.textContent('#opening');
  console.log('   opening after 2...d6:', openingName);
  assert(openingName === "Philidor Defense", 'shows the opening name');
  assert((await page.$$eval('#moves .move', (els) => els.slice(0, 3).every((m) => m.querySelector('.badge')?.dataset.label === 'book'))), 'the first moves are book');
  assert(await page.locator('#show-better').count() === 0, 'a book move does not offer a better move');

  // Features: explanations, checked against the sample game's known moments
  const why = async (ply) => { await page.click(`[data-ply="${ply}"]`); const el = page.locator('#explanation'); return await el.count() ? el.textContent() : null; };
  const whys = {}; for (const p of [18, 19, 25, 27, 31, 33]) whys[p] = await why(p);
  console.log('   explanations:', JSON.stringify(whys));
  assert(whys[33] === 'Checkmate.', 'explains checkmate');
  assert(whys[31].includes('queen') && whys[31].includes('mate'), 'explains the queen sacrifice');

  // Features: accuracy by phase
  const phaseRows = await page.$$eval('[data-phase]', (rows) => rows.map((r) => [...r.cells].map((c) => c.textContent).join(' ')));
  console.log('  ', phaseRows.join(' | '));
  assert(phaseRows.length === 3 && !phaseRows[0].includes('–'), 'shows accuracy by phase');

  // Features: sound, with a spy on the audio system set up by the page's init script
  const audioCalls = () => page.evaluate(() => window.__audio);
  await page.keyboard.press('Home');
  const a0 = await audioCalls();
  await page.click('[data-ply="1"]');
  const a1 = await audioCalls();
  assert(a1 > a0, 'arriving at a move plays a sound');
  await page.keyboard.press('ArrowLeft');
  assert(await audioCalls() === a1, 'stepping back is silent');
  await page.click('#sound');
  await page.click('[data-ply="2"]');
  assert(await audioCalls() === a1, 'the sound button mutes');
  await page.reload();
  await page.click('#sample'); await page.click('#analyse');
  await page.waitForSelector('#panel');
  await page.waitForSelector('#progress', { state: 'detached', timeout: 300000 });
  assert((await page.getAttribute('#sound', 'aria-label')) === 'Turn sound on', 'muting is remembered after reloading');
  await page.click('#sound');

  // Features: autoplay
  await page.selectOption('#speed', '500');
  await page.click('#autoplay');
  assert(await page.textContent('#autoplay') === 'Pause', 'autoplay shows a pause button');
  assert(await page.locator('.move.current').getAttribute('data-ply') === '1', 'autoplay starts straight away');
  await page.waitForTimeout(1300);
  const midPly = Number(await page.locator('.move.current').getAttribute('data-ply'));
  assert(midPly === 3 || midPly === 4, `autoplay moves at the chosen speed (ply ${midPly})`);
  await page.click('#autoplay');
  await page.waitForTimeout(800);
  assert(Number(await page.locator('.move.current').getAttribute('data-ply')) === midPly, 'pause stops it');
  await page.click('#autoplay');
  await page.keyboard.press('ArrowLeft');
  const held = await page.locator('.move.current').getAttribute('data-ply');
  await page.waitForTimeout(800);
  assert(await page.locator('.move.current').getAttribute('data-ply') === held && await page.textContent('#autoplay') === 'Autoplay', 'stepping by hand stops autoplay');
  await page.click('[data-ply="32"]');
  await page.click('#autoplay');
  await page.waitForTimeout(1000);
  assert(await page.locator('.move.current').getAttribute('data-ply') === '33' && await page.textContent('#autoplay') === 'Autoplay', 'autoplay stops at the end');
  await page.click('#autoplay');
  assert(await page.locator('.move.current').getAttribute('data-ply') === '1', 'pressing play at the end starts again');
  await page.click('#autoplay');
  await page.selectOption('#speed', '1000');

  // Features: trying your own moves, by dragging and by clicking
  const squareXY = async (sq) => { const b = await page.locator('#board').boundingBox(); const s = b.width / 8; return [b.x + (sq.charCodeAt(0) - 97 + 0.5) * s, b.y + (8 - Number(sq[1]) + 0.5) * s]; };
  const drag = async (a, z) => { const [x1, y1] = await squareXY(a), [x2, y2] = await squareXY(z); await page.mouse.move(x1, y1); await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 }); await page.mouse.move(x2, y2, { steps: 4 }); await page.waitForTimeout(60); await page.mouse.up(); }; // The pauses give the board a frame to notice the drag, as a real hand always does.
  await page.keyboard.press('Home');
  await page.waitForTimeout(250);
  await drag('d2', 'd5');
  await page.waitForTimeout(250);
  assert(await page.locator('#explore-card').count() === 0, 'an illegal drag does nothing');
  await drag('e2', 'e4');
  await page.waitForTimeout(250);
  assert(await page.locator('#explore-card').count() === 0 && await page.locator('.move.current').getAttribute('data-ply') === '1', "playing the game's own move just carries on through the game");
  await page.keyboard.press('Home');
  await page.waitForTimeout(250);
  await drag('d2', 'd4');
  await page.waitForSelector('#explore-card');
  assert((await page.locator('[data-line-ply]').allTextContents()).join() === 'd4', 'a dragged move starts your own line');
  await page.waitForSelector('#explore-eval', { timeout: 60000 });
  await page.waitForTimeout(250);
  assert(await page.locator('.cg-shapes line').count() === 1, 'the engine replies with an arrow');
  console.log('   explore:', await page.textContent('#explore-status'), await page.textContent('#explore-eval'));
  const [cx1, cy1] = await squareXY('d7'), [cx2, cy2] = await squareXY('d5');
  await page.mouse.click(cx1, cy1); await page.waitForTimeout(100); await page.mouse.click(cx2, cy2);
  await page.waitForTimeout(250);
  assert((await page.locator('[data-line-ply]').allTextContents()).join() === 'd4,d5', 'moving by clicking works too');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(200);
  await drag('g8', 'f6');
  await page.waitForTimeout(250);
  const replaced = (await page.locator('[data-line-ply]').allTextContents()).join();
  assert(replaced === 'd4,Nf6', `trying a different move replaces the rest of the line (${replaced})`);
  await page.screenshot({ path: `${out}/${name}-explore.png` });
  await page.click('#best');
  await page.waitForTimeout(200);
  assert(await page.locator('#explore-card').count() === 0 && await page.locator('.cg-shapes line').count() === 0, 'back to game leaves your moves');
  assert((await page.locator('cg-board piece.white.pawn').evaluateAll((e) => e.length)) === 8, 'the game position is restored');

  // Improve tab: the report for each side, and its moves opening on the board.
  await page.keyboard.press('Home');
  await page.click('[data-tab="improve"]');
  const intro = await page.textContent('.improve-intro');
  console.log('   improve:', intro, (await page.$$eval('.finding', (f) => f.map((x) => x.querySelector('.finding-title').textContent))).join(' | '));
  assert(intro.startsWith('White made'), 'the report covers the selected side');
  assert(await page.locator('.strengths li').count() > 0, 'the report says what went well');
  await page.click('[data-play-as="black"]');
  await page.waitForTimeout(50);
  assert((await page.textContent('.improve-intro')).startsWith('Black made'), 'the report follows Play as');
  const findings = await page.locator('.finding').count();
  assert(findings > 0, 'the report lists what Black should work on');
  await page.locator('.finding .chip').first().click();
  await page.waitForTimeout(250);
  assert(await page.locator('.cg-shapes line').count() === 1, 'a move in the report opens its line with an arrow');
  assert(await page.locator('#improve').isVisible(), 'the report stays open while looking at the board');
  assert(await page.locator('.finding .chip.current').count() === 1, 'the open move is highlighted in the report');
  await page.screenshot({ path: `${out}/${name}-improve.png` });
  await page.click('#best');
  await page.click('[data-tab="review"]');
  await page.click('[data-play-as="white"]');
  await page.keyboard.press('Home');

  // Play as: the board follows the selected side, and categories step through only that side's moves.
  const orientation = () => page.locator('.cg-wrap').evaluate((w) => (w.classList.contains('orientation-black') ? 'black' : 'white'));
  const countsBefore = await page.textContent('#summary');
  assert(await orientation() === 'white', 'starts as white with white at the bottom');
  const toggleBox = await page.locator('.play-as').boundingBox();
  const panelBox = await page.locator('#panel').boundingBox();
  assert(toggleBox.x - panelBox.x < 30 && toggleBox.y - panelBox.y < 30, 'toggle sits at the top left of the sidebar');
  const pliesFor = (label, side) => page.$$eval('#moves .move', (els, [label, side]) => els.filter((m) => m.querySelector('.badge')?.dataset.label === label && Number(m.dataset.ply) % 2 === (side === 'white' ? 1 : 0)).map((m) => m.dataset.ply), [label, side]);
  for (const side of ['white', 'black']) {
    await page.click(`[data-play-as="${side}"]`);
    await page.waitForTimeout(100);
    assert(await orientation() === side, `choosing ${side} puts ${side} at the bottom`);
    assert(await page.locator(`[data-play-as="${side}"]`).getAttribute('aria-pressed') === 'true', `${side} is shown as selected`);
    assert(await page.textContent('#summary') === countsBefore, 'counts for both sides stay the same');
    assert((await page.textContent('#player-bottom')).includes(side === 'white' ? 'Morphy' : 'Duke'), `${side} player's name is at the bottom`);
    for (const label of ['book', 'brilliant', 'great', 'best', 'star', 'inaccuracy', 'mistake', 'miss', 'blunder']) {
      const expected = await pliesFor(label, side);
      const button = page.locator(`[data-category="${label}"]`);
      if (!expected.length) { assert(await button.isDisabled(), `${side} has no ${label}, so it's disabled`); continue; }
      await page.keyboard.press('Home');
      await page.click('[data-ply="1"]');
      await page.keyboard.press('ArrowLeft');
      const seen = [];
      for (let i = 0; i < expected.length + 1; i++) {
        await button.click();
        seen.push(await page.locator('.move.current').getAttribute('data-ply'));
      }
      assert(JSON.stringify(seen) === JSON.stringify([...expected, expected[0]]), `${side} ${label} cycles in order and wraps: ${seen.join(',')}`);
    }
  }
  await page.screenshot({ path: `${out}/${name}-black.png` });
  await page.click('[data-play-as="white"]');
  assert(await page.locator('[data-category="good"]').count() === 0, 'good is not clickable');
  await page.click('[data-ply="10"]'); await page.click('#best'); await page.click('[data-category="brilliant"]');
  assert(await page.locator('#line-card').count() === 0, 'category click leaves the best-move line');

  // Blasts: shown on arrival at these labels only, bigger for brilliant, with the right colour and square.
  const firstPly = async (label) => (await pliesFor(label, label === 'mistake' ? 'black' : 'white'))[0];
  const blast = () => page.locator('[data-fx]');
  await page.click('[data-ply="1"]');
  assert(await blast().count() === 0, 'a best move has no blast');
  const reach = (l) => page.locator(`.fx-${l} .fx-glow`).evaluate((g) => g.offsetWidth);
  const reaches = {};
  for (const [label, rgb] of [['great', 'rgb(36, 80, 200)'], ['brilliant', 'rgb(25, 195, 230)'], ['mistake', 'rgb(244, 207, 31)']]) {
    const ply = await firstPly(label);
    await page.click(`[data-ply="${ply}"]`);
    assert(await page.locator(`[data-fx="${label}"]`).count() === 1, `${label} move plays a blast`);
    assert(await page.locator(`.fx-${label}`).evaluate((b) => getComputedStyle(b).color) === rgb, `${label} blast colour is ${rgb}`);
    const burst = await page.locator(`.fx-${label}`).boundingBox();
    const badgeBox = await page.locator('.on-board').boundingBox();
    assert(Math.abs(burst.x + burst.width - (badgeBox.x + badgeBox.width * 0.7)) < 2 && Math.abs(burst.y - (badgeBox.y + badgeBox.height * 0.3)) < 2, `${label} blast is on the move's square`);
    reaches[label] = await reach(label);
    await page.waitForTimeout(330);
    await page.screenshot({ path: `${out}/${name}-fx-${label}.png` });
    await page.waitForTimeout(1400);
    assert(await blast().count() === 0, `${label} blast cleans itself up`);
  }
  assert(reaches.brilliant > reaches.great * 2 && reaches.mistake === reaches.great, `brilliant is much bigger (${JSON.stringify(reaches)})`);
  const g = await firstPly('great');
  await page.click(`[data-ply="${g - 1}"]`);
  await page.keyboard.press('ArrowRight');
  assert(await page.locator('[data-fx="great"]').count() === 1, 'stepping forward onto a move plays its blast');
  await page.keyboard.press('ArrowRight');
  assert(await blast().count() === 0, 'moving on clears the blast');
  await page.keyboard.press('ArrowLeft');
  assert(await blast().count() === 0, 'stepping back onto it does not replay the blast');
  await page.waitForTimeout(200);

  // Graph dots: only the four chosen labels, each at its move.
  const dots = await page.$$eval('.gdot', (els) => els.map((d) => [d.getAttribute('class').split('gdot-')[1], d.dataset.dotPly]));
  const wanted = (await page.$$eval('#moves .move', (els) => els.map((m) => [m.querySelector('.badge')?.dataset.label, m.dataset.ply]))).filter(([l]) => ['brilliant', 'great', 'mistake', 'miss', 'blunder'].includes(l));
  assert(JSON.stringify(dots) === JSON.stringify(wanted) && dots.length > 0, `graph dots match moves: ${dots.map((d) => d.join('@')).join(' ')}`);
  const geometry = await page.evaluate(() => { const s = document.querySelector('.graph').getBoundingClientRect(); const d = document.querySelector('.gdot').getBoundingClientRect(); return { x: d.left + d.width / 2, y: d.top + d.height / 2, left: s.left, width: s.width, ply: document.querySelector('.gdot').dataset.dotPly }; });
  await page.mouse.click(geometry.x, geometry.y);
  assert(await page.locator('.move.current').getAttribute('data-ply') === geometry.ply, 'clicking a dot goes to its move');
  await page.screenshot({ path: `${out}/${name}-dots.png` });

  // Phone layout
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert(overflow <= 0, `no sideways scrolling on a phone (${overflow})`);
  await page.screenshot({ path: `${out}/${name}-phone.png`, fullPage: true });
  const category = page.locator('[data-category="brilliant"]');
  await category.scrollIntoViewIfNeeded();
  await category.click();
  await page.waitForTimeout(200);
  const onScreen = await page.evaluate(() => { const b = document.getElementById('board').getBoundingClientRect(), c = document.querySelector('[data-category="brilliant"]').getBoundingClientRect(); return b.top >= 0 && b.bottom <= c.top && c.bottom <= innerHeight; });
  assert(onScreen, 'on a phone the board stays visible while tapping a category');
  await page.screenshot({ path: `${out}/${name}-phone-tap.png` });

  assert(errors.length === 0, 'no browser errors ' + errors.join('|'));

  // Clicking during analysis, and an unusual game: black moves first, with a promotion, clocks and a variation.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.click('#new');
  await page.fill('textarea', `[Event "x"]\n[White "<img src=x onerror=alert(1)>"]\n[Black "B"]\n[SetUp "1"]\n[FEN "4k3/P7/8/8/8/8/8/4K2R b K - 0 40"]\n\n40... Kd7 {[%clk 0:01:00]} (40... Kf7) 41. a8=Q Kc7 42. O-O *`);
  await page.click('#analyse');
  await page.click('[data-ply="2"]');
  assert(await page.locator('.move.current').getAttribute('data-ply') === '2', 'a move can be clicked during analysis');
  await page.waitForSelector('#progress', { state: 'detached', timeout: 120000 });
  const odd = await page.$$eval('#moves .move', (els) => els.map((e) => e.textContent.replace(/^[^A-Za-z]+/, '') + ':' + e.querySelector('.badge')?.dataset.label));
  console.log('  ', odd.join(' '));
  assert(odd.length === 4 && odd.every((l) => !l.endsWith('undefined')), 'black-first game with promotion and castling is fully labelled');
  assert((await page.locator('#player-bottom').textContent()).includes('<img'), 'player names are shown as plain text');

  await page.click('#new');
  await page.fill('textarea', '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3#');
  await page.click('#analyse');
  await page.waitForSelector('#panel');
  await page.waitForSelector('#progress', { state: 'detached', timeout: 120000 });
  assert(await page.locator('.gdot-blunder').count() > 0, 'blunders appear as red dots');
  assert(await page.locator('.gdot-blunder').first().evaluate((d) => getComputedStyle(d).fill) === 'rgb(224, 53, 43)', 'blunder dots are red');
  await page.click('[data-category="blunder"]');
  assert(await page.locator('[data-fx="blunder"]').count() === 1, 'a blunder plays a blast');
  assert(await page.getAttribute('#coach', 'data-mood') === 'shock', 'the coach is shocked by a blunder');
  await page.waitForTimeout(330);
  await page.screenshot({ path: `${out}/${name}-fx-blunder.png` });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${name}-blunders.png` });

  // Miss: White leaves a queen en prise, Black doesn't take it.
  await page.click('#new');
  await page.fill('textarea', '1. e4 d5 2. Qg4 a6 3. Qd1 *');
  await page.click('#analyse');
  await page.waitForSelector('#panel');
  await page.waitForSelector('#progress', { state: 'detached', timeout: 120000 });
  const missed = await page.$$eval('#moves .move', (els) => els.map((e) => e.textContent.replace(/^[^A-Za-z]+/, '') + ':' + e.querySelector('.badge')?.dataset.label));
  console.log('  ', missed.join(' '));
  await page.click('[data-ply="4"]');
  console.log('   miss card:', await page.textContent('#move-card'));
  assert(missed[3] === 'a6:miss', 'failing to take a hanging queen is a miss');
  assert(await page.locator('.gdot-miss').count() === missed.filter((l) => l.endsWith(':miss')).length, 'misses show on the graph');

  // The username picks the side, case-insensitively, and is remembered.
  await page.click('#new');
  await page.fill('#username', 'duke KARL and count isouard');
  await page.click('#sample'); await page.click('#analyse');
  await page.waitForSelector('[data-play-as="black"][aria-pressed="true"]');
  assert((await page.locator('.cg-wrap').evaluate((w) => w.classList.contains('orientation-black'))), 'a username matching Black opens from Black');
  await page.click('#new');
  assert(await page.inputValue('#username') === 'duke KARL and count isouard', 'the username is remembered');
  await page.fill('#username', 'Paul Morphy');
  await page.click('#analyse'); // Keeps the previous text out: the box is empty after New game.
  await page.click('#sample'); await page.click('#analyse');
  await page.waitForSelector('[data-play-as="white"][aria-pressed="true"]');
  await page.click('#new');
  await page.fill('#username', 'someone else');
  await page.click('#sample'); await page.click('#analyse');
  await page.waitForSelector('[data-play-as="white"][aria-pressed="true"]');
  assert(true, 'a username matching nobody opens from White');
  await page.click('#new');
  await page.fill('#username', '');
  await page.click('#analyse');

  // The board fills the available space on common desktop sizes, with nothing cut off.
  await page.click('#sample'); await page.click('#analyse');
  await page.waitForSelector('#board');
  for (const [w, h] of [[1920, 1080], [1536, 864], [1366, 768], [1280, 720]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(200);
    const m = await page.evaluate(() => ({ board: document.getElementById('board').getBoundingClientRect().width, bottom: document.querySelector('.controls').getBoundingClientRect().bottom, panel: document.getElementById('panel').getBoundingClientRect().bottom, sx: document.documentElement.scrollWidth - innerWidth, sy: document.documentElement.scrollHeight - innerHeight }));
    console.log(`   ${w}x${h}: board ${Math.round(m.board)}px, controls end ${Math.round(m.bottom)}, scroll ${m.sx},${m.sy}`);
    assert(m.bottom <= h && m.panel <= h && m.sx <= 0 && m.sy <= 0, `everything fits at ${w}x${h}`);
    assert(m.board >= Math.min(h - 150, w - 480), `board is large at ${w}x${h}`);
    await page.screenshot({ path: `${out}/${name}-desktop-${w}.png` });
  }

  // Saved games: kept across reloads, opened without the engine, deleted only on a second click.
  await page.click('#new');
  await page.waitForSelector('.saved-row');
  const savedCount = await page.locator('.saved-row').count();
  console.log('   saved games:', savedCount);
  assert(savedCount >= 3, 'finished reviews are saved automatically');
  await page.reload();
  assert(await page.locator('.saved-row').count() === savedCount || (await page.waitForSelector('.saved-row'), await page.locator('.saved-row').count() === savedCount), 'saved games survive a reload');
  let engineLoads = 0;
  await page.route('**/engine/**', (r) => { engineLoads++; return r.continue(); });
  await page.locator('.saved-row', { hasText: 'Paul Morphy' }).locator('.saved-open').click();
  await page.waitForSelector('#start-card');
  assert((await page.textContent('#start-card')).includes('ready') && await page.locator('#progress').count() === 0, 'a saved game opens fully reviewed');
  assert(engineLoads === 0, 'opening a saved game does not run the engine');
  assert(await page.locator('[data-category="brilliant"]').isEnabled(), 'its labels are back');
  await page.click('#new');
  await page.click('#sample'); await page.click('#analyse');
  await page.waitForSelector('#start-card');
  assert(await page.locator('#progress').count() === 0 && engineLoads === 0, 'pasting a saved game again reuses it');
  await page.unroute('**/engine/**');
  await page.click('#new');
  await page.waitForSelector('.saved-row');

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  const backup = `${out}/${name}-backup.json`;
  await download.saveAs(backup);
  const { readFileSync, writeFileSync } = await import('node:fs');
  const backupData = JSON.parse(readFileSync(backup, 'utf8'));
  assert(backupData.games.length === savedCount, 'the backup holds every game');

  const removeButton = page.locator('.saved-row', { hasText: 'Paul Morphy' }).locator('[data-delete]');
  await removeButton.click();
  await page.waitForTimeout(200);
  assert(await page.locator('.saved-row').count() === savedCount && (await removeButton.textContent()) === 'Really delete?', 'the first click on delete only asks');
  await removeButton.click();
  await page.waitForFunction((n) => document.querySelectorAll('.saved-row').length === n - 1, savedCount);
  assert(true, 'the second click deletes');

  await page.setInputFiles('#import-file', backup);
  await page.waitForFunction((n) => document.querySelectorAll('.saved-row').length === n, savedCount);
  assert((await page.textContent('#saved-note')).startsWith(`Imported ${savedCount}`), 'a backup restores the games');
  const tampered = JSON.parse(JSON.stringify(backupData));
  tampered.games[0].analyses = tampered.games[0].analyses.slice(1);
  tampered.games.push({ pgn: 'not chess', nodes: 1, analyses: [] });
  writeFileSync(`${out}/${name}-tampered.json`, JSON.stringify(tampered));
  await page.setInputFiles('#import-file', `${out}/${name}-tampered.json`);
  await page.waitForFunction(() => document.getElementById('saved-note')?.textContent.includes('skipped 2'));
  assert(true, 'a damaged backup entry is skipped, not imported');
  writeFileSync(`${out}/${name}-junk.json`, '{oops');
  await page.setInputFiles('#import-file', `${out}/${name}-junk.json`);
  await page.waitForFunction(() => document.getElementById('saved-note')?.textContent.includes("isn't a PGN Review backup"));
  assert(true, 'a file that is not a backup is rejected');
  await page.screenshot({ path: `${out}/${name}-home.png`, fullPage: true });

  // Engine failing to load shows an error instead of hanging silently.
  const ctx = await browser.newContext();
  const broken = await ctx.newPage();
  await broken.route('**/engine/**', (r) => r.abort());
  await broken.goto(base);
  await broken.click('#sample');
  await broken.click('#analyse');
  await broken.waitForSelector('.error', { timeout: 20000 });
  console.log('   engine failure message:', await broken.textContent('.error'));
  await ctx.close();
  await browser.close();
}
