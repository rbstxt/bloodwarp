// Scratch only lets its own site read project tokens, so this passes them on. Everything else
// (project data, costumes, sounds) goes straight from Scratch to the browser.
const text = (message, status) => new Response(message, {
    status, headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store'}
});

export async function handleApi (request) {
    const match = /^\/api\/project\/(\d{1,15})$/.exec(new URL(request.url).pathname);
    if (!match) return text('ページがありません。', 404);
    if (request.method !== 'GET') return text('使えない操作です。', 405);
    let response;
    try {
        response = await fetch(`https://api.scratch.mit.edu/projects/${match[1]}`, {signal: AbortSignal.timeout(10000)});
    } catch (_) {
        return text('Scratchに接続できませんでした。少し待ってからもう一度試してください。', 502);
    }
    if (response.status === 404) return text('作品が見つかりません。共有されていないか、IDが違います。', 404);
    if (!response.ok) return text(`Scratchがエラーを返しました（${response.status}）。`, 502);
    const project = await response.json();
    return Response.json({
        title: String(project.title || ''),
        author: String((project.author && project.author.username) || ''),
        token: String(project.project_token || ''),
        modified: String((project.history && project.history.modified) || '')
    }, {headers: {'cache-control': 'private, max-age=30'}});
}
