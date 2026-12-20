/**
 * zip.js
 * 外部ライブラリを使わない、無圧縮（STORE 方式）の ZIP 作成処理。
 * 画像・動画はもともと圧縮済みのため、無圧縮でもサイズはほぼ変わらない。
 */

// CRC-32 計算用のテーブル（ZIP 形式で必須のチェックサム）
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** バイト列の CRC-32 を計算 */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 日時を ZIP 用の MS-DOS 形式（時刻, 日付）に変換 */
function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/**
 * ZIP ファイルを作成する
 * @param {{path:string, data:Uint8Array}[]} entries 格納するファイル（path はフォルダ区切り "/"）
 * @returns {Blob} application/zip の Blob
 */
export function createZip(entries) {
  const encoder = new TextEncoder();
  const { time, date } = dosDateTime(new Date());
  const parts = [];      // ZIP 本体を構成するバイト列（Blob にまとめるため配列で保持）
  const central = [];    // 末尾の目次（セントラルディレクトリ）
  let offset = 0;

  for (const e of entries) {
    const name = encoder.encode(e.path);
    const data = e.data;
    const crc = crc32(data);

    // ローカルファイルヘッダ（30 バイト + ファイル名）
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // シグネチャ
    local.setUint16(4, 20, true);         // 展開に必要なバージョン
    local.setUint16(6, 0x0800, true);     // フラグ: ファイル名は UTF-8
    local.setUint16(8, 0, true);          // 圧縮方式: 無圧縮
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); // 圧縮後サイズ
    local.setUint32(22, data.length, true); // 元サイズ
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, data);

    // セントラルディレクトリのエントリ（46 バイト + ファイル名）
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint16(30, 0, true);
    cen.setUint16(32, 0, true);
    cen.setUint16(34, 0, true);
    cen.setUint16(36, 0, true);
    cen.setUint32(38, 0, true);
    cen.setUint32(42, offset, true);      // ローカルヘッダの位置
    central.push(new Uint8Array(cen.buffer), name);

    offset += 30 + name.length + data.length;
  }

  const centralSize = central.reduce((n, p) => n + p.length, 0);
  // 終端レコード（22 バイト）
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
