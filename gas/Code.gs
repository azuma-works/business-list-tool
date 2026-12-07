/**
 * 営業先リスト収集ツール (Google Apps Script 版)
 *
 * スプレッドシートの中で完結する形の実装です。
 * 「入力」シートに地域と業種を入れてメニューから実行すると、
 * 公式 API で事業者を集め、Web サイトの診断と気になる点の要約を行い、
 * 「結果」シートに一覧を書き出します。
 *
 * パイプラインは Python 版 (../main.py) と同じ構成です:
 *   収集 (Places API / モック) → 診断 (PageSpeed / SSL) → 要約 (生成 AI / ルールベース) → 出力
 *
 * 取得方法は公式 API のみ (スクレイピングは行いません)。
 * 個人の氏名・メールアドレスなどの個人情報は収集しません。
 *
 * API キーはスクリプトプロパティに保存します:
 *   GOOGLE_PLACES_API_KEY (必須: 本番収集用)
 *   OPENAI_API_KEY        (任意: 生成 AI 要約用)
 *   OPENAI_BASE_URL       (任意: 既定 https://api.openai.com/v1)
 *   OPENAI_MODEL          (任意: 既定 gpt-4o-mini)
 * PageSpeed Insights API はスクリプトプロパティ PAGESPEED_API_KEY があればキー付き、なければキーなしで利用します。
 */

// ===== 定数 =====

var PLACES_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
var PLACES_DETAIL_URL = 'https://places.googleapis.com/v1/places/';
var PAGESPEED_URL = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

var INPUT_SHEET_NAME = '入力';
var RESULT_SHEET_NAME = '結果';

var RESULT_COLUMNS = [
  '事業者名',
  '業種',
  '所在地',
  'WebサイトURL',
  'スマホ対応',
  'SSL',
  '表示速度スコア',
  '気になる点',
];

/** 「入力」シートの地域 (B1) で選択できる地域一覧 (ドロップダウン用。自由入力も可) */
var REGION_LIST = [
  '千代田区',
  '中央区',
  '港区',
  '新宿区',
  '文京区',
  '台東区',
  '墨田区',
  '江東区',
  '品川区',
  '目黒区',
  '大田区',
  '世田谷区',
  '渋谷区',
  '中野区',
  '杉並区',
  '豊島区',
  '北区',
  '荒川区',
  '板橋区',
  '練馬区',
  '足立区',
  '葛飾区',
  '江戸川区',
  '八王子市',
  '立川市',
  '武蔵野市',
  '町田市',
  '府中市',
  '調布市',
  '横浜市',
  '川崎市',
  'さいたま市',
  '千葉市',
  '船橋市',
  '松戸市',
  '柏市',
];

/** 「入力」シートの業種 (B2) で選択できる業種一覧 (ドロップダウン用。自由入力も可) */
var INDUSTRY_LIST = [
  '美容室',
  '理容室',
  'カフェ',
  'レストラン',
  '居酒屋',
  'ベーカリー',
  '歯科医院',
  'クリニック',
  '整体・整骨院',
  'ネイルサロン',
  'エステサロン',
  'フィットネスジム',
  '学習塾',
  '不動産会社',
  '工務店',
  '自動車整備工場',
  'ペットサロン',
  'クリーニング店',
  '花屋',
  '薬局',
];

var NO_WEBSITE_SUMMARY = 'Webサイトがなく、オンラインで見つけてもらいにくい状態です。';

/** モック用サンプルデータ (data/sample_businesses.json と同一内容) */
var MOCK_BUSINESSES = [
  { name: '美容室ルミエール銀座', industry: '美容室', address: '東京都中央区銀座3丁目（サンプル住所）', website: 'https://www.earth-hair.com/' },
  { name: 'ヘアサロン粋 日本橋', industry: '美容室', address: '東京都中央区日本橋2丁目（サンプル住所）', website: 'https://www.ash-hair.com/' },
  { name: 'ビューティサロン月島', industry: '美容室', address: '東京都中央区月島1丁目（サンプル住所）', website: '' },
  { name: 'カフェ・ド・中央', industry: 'カフェ', address: '東京都中央区京橋2丁目（サンプル住所）', website: 'https://www.starbucks.co.jp/' },
  { name: '喫茶つきじ', industry: 'カフェ', address: '東京都中央区築地4丁目（サンプル住所）', website: 'https://www.doutor.co.jp/' },
];

// ===== メニュー =====

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('営業先リスト収集')
    .addItem('設定（APIキー）', 'showApiKeySettings')
    .addItem('収集を実行', 'runCollection')
    .addItem('モックで試す', 'runMock')
    .addToUi();
}

// ===== 設定（APIキー） =====

/**
 * API キーの設定状況を表示し、プロンプトで入力を受けて
 * スクリプトプロパティに保存する。空入力の場合は変更しない。
 */
function showApiKeySettings() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();

  var targets = [
    { key: 'GOOGLE_PLACES_API_KEY', label: 'Google Places API キー（本番収集に必須）' },
    { key: 'PAGESPEED_API_KEY', label: 'PageSpeed Insights API キー（診断スコア用・任意。未設定時はキーなしで試行）' },
    { key: 'OPENAI_API_KEY', label: 'OpenAI 互換 API キー（生成 AI 要約用・任意）' },
  ];

  var statusLines = targets.map(function (t) {
    return t.key + ': ' + (props.getProperty(t.key) ? '設定済み' : '未設定');
  });
  ui.alert('現在の設定状況\n' + statusLines.join('\n') + '\n\n続いてキー入力のプロンプトを表示します（空のまま OK すると変更しません）。');

  targets.forEach(function (t) {
    var res = ui.prompt(t.label + '\n現在の値: ' + (props.getProperty(t.key) ? '設定済み' : '未設定'));
    if (res.getSelectedButton() !== ui.Button.OK) return;
    var value = res.getResponseText().trim();
    if (value) {
      props.setProperty(t.key, value);
    }
  });

  ui.alert('設定を保存しました。');
}

// ===== 入力・結果シート =====

/**
 * 「入力」シートがなければ作成し、ラベル (A1=地域 / A2=業種) を用意する。
 * B1 (地域) と B2 (業種) には候補リストのドロップダウンを設定する
 * (allowInvalid = true なので、リストにない値の自由入力も受け付ける)。
 */
function ensureInputSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(INPUT_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(INPUT_SHEET_NAME, 0);
  }
  if (!sheet.getRange('A1').getValue()) sheet.getRange('A1').setValue('地域');
  if (!sheet.getRange('A2').getValue()) sheet.getRange('A2').setValue('業種');
  sheet.getRange('B1').setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(REGION_LIST, true)
      .setAllowInvalid(true)
      .build()
  );
  sheet.getRange('B2').setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInList(INDUSTRY_LIST, true)
      .setAllowInvalid(true)
      .build()
  );
  // 見た目: ラベル列は太字＋薄い青地、入力欄とあわせて罫線、列幅
  sheet.getRange('A1:A2')
    .setFontWeight('bold')
    .setBackground('#dbe7f3')
    .setHorizontalAlignment('center');
  sheet.getRange('A1:B2').setBorder(true, true, true, true, true, true, '#b7c9e2', SpreadsheetApp.BorderStyle.SOLID);
  sheet.setColumnWidth(1, 70);
  sheet.setColumnWidth(2, 220);
  return sheet;
}

/** 「入力」シートの B1 (地域) と B2 (業種) を読む */
function readInput_() {
  var sheet = ensureInputSheet_();
  return {
    area: String(sheet.getRange('B1').getValue() || '').trim(),
    industry: String(sheet.getRange('B2').getValue() || '').trim(),
  };
}

/** 「結果」シートがなければ作成し、ヘッダー行を用意する */
function ensureResultSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(RESULT_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(RESULT_SHEET_NAME);
  }
  sheet.getRange(1, 1, 1, RESULT_COLUMNS.length).setValues([RESULT_COLUMNS]);
  return sheet;
}

/** 結果行 (2 次元配列) を「結果」シートへ書き出す (前回の結果は消去する) */
function writeResults_(rows) {
  var sheet = ensureResultSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    var oldRange = sheet.getRange(2, 1, lastRow - 1, RESULT_COLUMNS.length);
    oldRange.clearContent();
    oldRange.clearFormat();
  }
  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, RESULT_COLUMNS.length).setValues(rows);
  }
  formatResultSheet_(sheet, rows.length);
  return sheet;
}

/**
 * 「結果」シートの見た目を整える。
 * ヘッダー行の色付け・固定、全データへの罫線、行ごとの帯色、
 * 列幅、スコアの色分け (90以上=緑 / 50〜89=橙 / 50未満・取得失敗=赤) を適用する。
 */
function formatResultSheet_(sheet, rowCount) {
  var colCount = RESULT_COLUMNS.length;

  // 列幅
  var widths = [180, 90, 260, 240, 80, 60, 95, 380];
  for (var c = 0; c < colCount; c++) {
    sheet.setColumnWidth(c + 1, widths[c]);
  }

  // ヘッダー行: 紺地に白字・太字・中央揃え、行を固定
  var header = sheet.getRange(1, 1, 1, colCount);
  header
    .setBackground('#1f4e79')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 28);
  sheet.setFrozenRows(1);

  if (rowCount <= 0) return;
  var data = sheet.getRange(2, 1, rowCount, colCount);

  // 罫線と帯色 (偶数行だけ薄い青)
  data.setBorder(true, true, true, true, true, true, '#b7c9e2', SpreadsheetApp.BorderStyle.SOLID);
  data.setVerticalAlignment('top');
  var backgrounds = [];
  for (var r = 0; r < rowCount; r++) {
    var rowBg = [];
    for (var k = 0; k < colCount; k++) {
      rowBg.push(r % 2 === 1 ? '#eef3f8' : '#ffffff');
    }
    backgrounds.push(rowBg);
  }
  data.setBackgrounds(backgrounds);

  // 中央揃えにする列: スマホ対応 (5) / SSL (6) / 表示速度スコア (7)
  [5, 6, 7].forEach(function (col) {
    sheet.getRange(2, col, rowCount, 1).setHorizontalAlignment('center');
  });
  // URL (4) と気になる点 (8) は折り返し
  [4, 8].forEach(function (col) {
    sheet.getRange(2, col, rowCount, 1).setWrap(true);
  });

  // スコアの色分け
  var scoreRange = sheet.getRange(2, 7, rowCount, 1);
  var values = scoreRange.getValues();
  var colors = [];
  var weights = [];
  for (var i = 0; i < rowCount; i++) {
    var v = String(values[i][0]);
    var n = parseInt(v, 10);
    if (!isNaN(n)) {
      colors.push([n >= 90 ? '#1e7d32' : n >= 50 ? '#b26a00' : '#c62828']);
      weights.push(['bold']);
    } else if (v === '取得失敗') {
      colors.push(['#c62828']);
      weights.push(['normal']);
    } else {
      colors.push(['#000000']);
      weights.push(['normal']);
    }
  }
  scoreRange.setFontColors(colors);
  scoreRange.setFontWeights(weights);
}

// ===== 収集部 (collect.py 相当) =====

/**
 * Google Places API (New) で地域×業種の事業者を収集する。
 * Text Search は 1 クエリ最大 60 件 (20 件 × 3 ページ) まで。
 * キーがない場合は結果を偽装せず例外を投げる。
 */
function fetchPlaces_(area, industry, limit) {
  var apiKey = (PropertiesService.getScriptProperties().getProperty('GOOGLE_PLACES_API_KEY') || '').trim();
  if (!apiKey) {
    throw new Error('スクリプトプロパティ GOOGLE_PLACES_API_KEY が設定されていません。メニュー「設定（APIキー）」から設定するか、「モックで試す」を使ってください。');
  }

  var maxResults = limit ? Math.max(1, Math.min(60, limit)) : 60;
  var businesses = [];
  var pageToken = null;

  while (businesses.length < maxResults) {
    var payload = {
      textQuery: area + ' ' + industry,
      languageCode: 'ja',
      pageSize: Math.min(20, maxResults - businesses.length),
    };
    if (pageToken) payload.pageToken = pageToken;

    var body = placesRequest_(
      PLACES_SEARCH_URL,
      apiKey,
      payload,
      'places.id,places.displayName,places.formattedAddress,nextPageToken'
    );

    var places = body.places || [];
    for (var i = 0; i < places.length; i++) {
      var place = places[i];
      var website = '';
      if (place.id) {
        var detail = placesRequest_(
          PLACES_DETAIL_URL + encodeURIComponent(place.id),
          apiKey,
          null,
          'websiteUri'
        );
        website = detail.websiteUri || '';
      }
      businesses.push({
        name: (place.displayName && place.displayName.text) || '',
        industry: industry,
        address: place.formattedAddress || '',
        website: website,
      });
      if (businesses.length >= maxResults) break;
    }

    pageToken = body.nextPageToken || null;
    if (!pageToken) break;
  }
  return businesses;
}

/** Places API へのリクエスト (Text Search は POST、Place Details は GET) */
function placesRequest_(url, apiKey, payload, fieldMask) {
  var options = {
    method: payload !== null ? 'post' : 'get',
    headers: {
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': fieldMask,
    },
    muteHttpExceptions: true,
  };
  if (payload !== null) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  var resp = UrlFetchApp.fetch(url, options);
  var code = resp.getResponseCode();
  var text = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error('Places API が HTTP ' + code + ' を返しました: ' + text.slice(0, 300));
  }
  return JSON.parse(text);
}

/** モック用サンプルデータを返す。業種指定時はその業種のみ (Python 版と同じ) */
function loadMock_(industry) {
  var businesses = MOCK_BUSINESSES.map(function (b) {
    return { name: b.name, industry: b.industry, address: b.address, website: b.website || '' };
  });
  if (industry) {
    businesses = businesses.filter(function (b) { return b.industry === industry; });
  }
  return businesses;
}

// ===== 診断部 (diagnose.py 相当) =====

/** PageSpeed API の応答 JSON から表示速度スコアを取り出す。
 * スマホ対応は現行 Lighthouse が viewport 監査を返さないため、
 * checkMobileViewport_ (HTML の viewport メタタグ確認) で別途判定する。 */
function parsePagespeed_(body) {
  var lighthouse = body.lighthouseResult || {};
  var categories = lighthouse.categories || {};
  var performance = categories.performance || {};
  var rawScore = performance.score;
  var score = (typeof rawScore === 'number') ? Math.round(rawScore * 100) : null;
  return { score: score, mobile: null };
}

/**
 * 対象ページの HTML を取得し、viewport メタタグの有無でスマホ対応を判定する。
 * 戻り値: true (対応) / false (未対応) / null (取得できず判定不能)
 */
function checkMobileViewport_(url) {
  try {
    var resp = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; business-list-tool/0.1)' }
    });
    if (resp.getResponseCode() >= 400) return null;
    var html = resp.getContentText();
    return /<meta[^>]*name\s*=\s*["']?viewport/i.test(html);
  } catch (e) {
    return null;
  }
}

/**
 * PageSpeed Insights API (モバイル戦略、キー設定時はキー付き) を実行する。
 * 失敗しても例外で落とさず、取得失敗として記録する。
 * 戻り値: { score, mobile, failed }
 */
function checkPagespeed_(url) {
  var requestUrl = PAGESPEED_URL +
    '?url=' + encodeURIComponent(url) +
    '&strategy=mobile&category=performance';
  var psiKey = (PropertiesService.getScriptProperties().getProperty('PAGESPEED_API_KEY') || '').trim();
  if (psiKey) {
    requestUrl += '&key=' + encodeURIComponent(psiKey);
  }
  try {
    var resp = UrlFetchApp.fetch(requestUrl, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) {
      return { score: null, mobile: null, failed: true };
    }
    var parsed = parsePagespeed_(JSON.parse(resp.getContentText()));
    if (parsed.score === null && parsed.mobile === null) {
      return { score: null, mobile: null, failed: true };
    }
    return { score: parsed.score, mobile: parsed.mobile, failed: false };
  } catch (e) {
    return { score: null, mobile: null, failed: true };
  }
}

/**
 * SSL (HTTPS) 対応を確認する。
 * 対象 URL へ HTTPS リクエストを試み、応答が返れば (HTTP エラーでも)
 * TLS は成立しているので「有」。SSL / 証明書系のエラーは「無」。
 * それ以外は判定不能として「不明」。
 * 戻り値: true / false / null
 */
function checkSsl_(url) {
  if (url.indexOf('https://') !== 0) {
    // http のみの URL は HTTPS 未対応として扱う前に https で試す
    url = url.replace(/^http:\/\//, 'https://');
  }
  try {
    UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    return true;
  } catch (e) {
    var message = String(e && e.message ? e.message : e);
    if (/ssl|certificate|証明書|handshake/i.test(message)) {
      return false;
    }
    return null;
  }
}

/** SSL 判定結果の表示ラベル (Python 版 ssl_label と同じ) */
function sslLabel_(value) {
  if (value === true) return '有';
  if (value === false) return '無';
  return '不明';
}

/** スマホ対応の表示ラベル (Python 版 mobile_label と同じ) */
function mobileLabel_(value) {
  if (value === true) return '対応';
  if (value === false) return '要改善';
  return '取得失敗';
}

/** 1 件分の診断 (PageSpeed + viewport + SSL) をまとめて実行する */
function diagnose_(url) {
  var ps = checkPagespeed_(url);
  var mobile = checkMobileViewport_(url);
  var sslOk = checkSsl_(url);
  return { score: ps.score, mobile: mobile, sslOk: sslOk, failed: ps.failed };
}

// ===== 要約部 (summarize.py 相当) =====

/** 診断結果から気になる点を 1〜2 行で組み立てる (Python 版 rule_based_summary と同じ) */
function ruleBasedSummary_(diag) {
  if (diag.failed) {
    return '診断情報を取得できませんでした。サイトの応答状況そのものの確認が必要です。';
  }
  var points = [];
  if (diag.score !== null && diag.score !== undefined) {
    if (diag.score < 50) {
      points.push('表示速度が遅く、訪問者の離脱につながりやすい状態です');
    } else if (diag.score < 90) {
      points.push('表示速度に改善の余地があります');
    }
  }
  if (diag.sslOk === false) {
    points.push('SSL（HTTPS）に対応しておらず、ブラウザで警告が表示されます');
  }
  if (diag.mobile === false) {
    points.push('スマホ表示の最適化（viewport 設定）に課題があります');
  }
  if (points.length === 0) {
    return '大きな問題は見当たりません。表示速度・スマホ対応・SSLはいずれも良好です。';
  }
  return points.slice(0, 2).join('。') + '。';
}

/**
 * OpenAI 互換 API で要約を生成する。
 * キー未設定時・失敗時は null を返し、呼び出し側がルールベースに代替する。
 */
function llmSummary_(name, url, diag) {
  var props = PropertiesService.getScriptProperties();
  var apiKey = (props.getProperty('OPENAI_API_KEY') || '').trim();
  if (!apiKey) return null;
  var baseUrl = (props.getProperty('OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '');
  var model = props.getProperty('OPENAI_MODEL') || 'gpt-4o-mini';

  var facts =
    '事業者名: ' + name + '\n' +
    'URL: ' + url + '\n' +
    '表示速度スコア(モバイル): ' + diag.score + '\n' +
    'スマホ対応(viewport監査): ' + diag.mobile + '\n' +
    'SSL: ' + diag.sslOk + '\n';

  var payload = {
    model: model,
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content: 'あなたは中小企業向けにホームページ改善を提案する営業支援アシスタントです。診断結果から、サイトの気になる点を日本語で1〜2行に要約してください。事実にないことは書かないでください。',
      },
      { role: 'user', content: facts },
    ],
  };

  try {
    var resp = UrlFetchApp.fetch(baseUrl + '/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + apiKey },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
    if (resp.getResponseCode() !== 200) return null;
    var body = JSON.parse(resp.getContentText());
    var text = body.choices[0].message.content.trim();
    return text || null;
  } catch (e) {
    return null;
  }
}

/** LLM 要約を試し、だめならルールベース要約を返す */
function summarize_(name, url, diag) {
  return llmSummary_(name, url, diag) || ruleBasedSummary_(diag);
}

// ===== 出力部 (report.py 相当) =====

/** 1 事業者分の結果行 (配列) を組み立てる。Web サイトがない事業者は診断列を「―」にする */
function buildRow_(business, diag, summary) {
  if (!business.website || !diag) {
    return [
      business.name,
      business.industry,
      business.address,
      'なし',
      '―',
      '―',
      '―',
      NO_WEBSITE_SUMMARY,
    ];
  }
  return [
    business.name,
    business.industry,
    business.address,
    business.website,
    mobileLabel_(diag.mobile),
    sslLabel_(diag.sslOk),
    (diag.score !== null && diag.score !== undefined) ? String(diag.score) : '取得失敗',
    summary,
  ];
}

// ===== 実行エントリポイント =====

/** 収集済み事業者リストに対して診断・要約を行い、結果行を組み立てる */
function collectRows_(businesses) {
  var rows = businesses.map(function (business) {
    if (business.website) {
      var diag = diagnose_(business.website);
      var summary = summarize_(business.name, business.website, diag);
      return buildRow_(business, diag, summary);
    }
    return buildRow_(business, null, '');
  });
  var withSite = businesses.filter(function (b) { return !!b.website; }).length;
  return { rows: rows, total: businesses.length, withSite: withSite };
}

/** 収集済み事業者リストに対して診断・要約・書き出しを行う共通処理 */
function runPipeline_(businesses) {
  var result = collectRows_(businesses);
  writeResults_(result.rows);
  return result;
}

/** メニュー「収集を実行」: 「入力」シートの地域・業種で本番収集する */
function runCollection() {
  var ui = SpreadsheetApp.getUi();
  var input = readInput_();
  if (!input.area || !input.industry) {
    ui.alert('「入力」シートの B1 に地域、B2 に業種を入力してください。');
    return;
  }
  try {
    var businesses = fetchPlaces_(input.area, input.industry);
    if (businesses.length === 0) {
      ui.alert('該当する事業者が見つかりませんでした。');
      return;
    }
    var result = runPipeline_(businesses);
    ui.alert('完了: ' + result.total + ' 件を収集 (Webサイトあり ' + result.withSite + ' 件) → 「結果」シートに出力しました。');
  } catch (e) {
    ui.alert('エラー: ' + e.message);
  }
}

/** メニュー「モックで試す」: サンプルデータで動かす (Places キー不要、診断は実サイトに対して実行) */
function runMock() {
  var ui = SpreadsheetApp.getUi();
  var input = readInput_();
  var businesses = loadMock_(input.industry);
  if (businesses.length === 0) {
    ui.alert('サンプルデータに「入力」シート B2 の業種に一致する事業者がありません。業種を空にするか「美容室」「カフェ」を入力してください。');
    return;
  }
  var result = runPipeline_(businesses);
  ui.alert('完了 (モック): ' + result.total + ' 件を収集 (Webサイトあり ' + result.withSite + ' 件) → 「結果」シートに出力しました。');
}

// ===== Web アプリ =====
// Web アプリとしてデプロイすると、コードを見せずに画面だけを共有できる。
// 実行はデプロイしたユーザーの権限で行われ、API キーはサーバー側に留まる。

/** Web アプリの画面 (Index.html) を返す。取得済みの結果があれば初期表示用に埋め込む */



function doGet(e) {
  var template = HtmlService.createTemplateFromFile('Index');
  template.initialRows = readSavedResults_();
  return template.evaluate().setTitle('営業先リスト収集ツール');
}

/**
 * 「結果」シートに保存済みのデータ行を文字列の 2 次元配列で返す。
 * Web アプリの初期表示 (取得済みサンプルデータ) 用。シートがなければ空配列。
 */
function readSavedResults_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return [];
  var sheet = ss.getSheetByName(RESULT_SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, RESULT_COLUMNS.length).getValues();
  return values.map(function (row) {
    return row.map(function (v) { return String(v); });
  });
}

/** 画面のドロップダウン候補 (地域・業種) を返す */
function apiGetLists() {
  return { regions: REGION_LIST, industries: INDUSTRY_LIST };
}

/** Web アプリ用: モックデータで収集・診断し、結果行を返す */
function apiRunMock(industry) {
  var businesses = loadMock_(String(industry || '').trim());
  if (businesses.length === 0) {
    throw new Error('サンプルデータにその業種の事業者がありません。業種を空にするか「美容室」「カフェ」を指定してください。');
  }
  return collectRows_(businesses);
}

/** Web アプリ用: Places API で本番収集・診断し、結果行を返す */
function apiRunCollection(area, industry) {
  area = String(area || '').trim();
  industry = String(industry || '').trim();
  if (!area || !industry) {
    throw new Error('地域と業種を入力してください。');
  }
  var businesses = fetchPlaces_(area, industry);
  if (businesses.length === 0) {
    throw new Error('該当する事業者が見つかりませんでした。');
  }
  return collectRows_(businesses);
}
