const http = require('http');

const PORT = Number(process.env.PORT) || 3000;

const request = http.request({
  hostname: 'localhost',
  port: PORT,
  path: '/health',
  method: 'GET',
  timeout: 1000
}, (response) => {
  let body = '';
  response.setEncoding('utf8');
  response.on('data', chunk => { body += chunk; });
  response.on('end', () => {
    let health = null;
    try { health = body ? JSON.parse(body) : null; } catch {}

    if (
      response.statusCode === 200 &&
      health?.status === 'UP' &&
      health?.service === 'express-backend'
    ) {
      console.log(`ON: proxy server is running at http://localhost:${PORT}`);
    } else {
      console.log('OFF: proxy server is not running');
    }
  });
});

request.on('timeout', () => {
  request.destroy();
  console.log('OFF: proxy server is not running');
});
request.on('error', () => {
  console.log('OFF: proxy server is not running');
});
request.end();
