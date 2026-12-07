/**
 * 営業先リスト収集ツール（共有用デモ）
 *
 * このプロジェクトは共有専用です。
 * - APIキーは一切設定していません
 * - 外部APIへのアクセス（UrlFetchApp等）は一切行いません
 * - 表示されるのは固定のサンプルデータのみです
 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('営業先リスト収集ツール（デモ）');
}
