const { checkUnifiedBackendHealth, enableUnifiedRoute } = require('./loginModes');

async function checkAndLoginGemini() {
  try {
    if (await checkUnifiedBackendHealth()) {
      const result = await enableUnifiedRoute('gemini');
      console.log(result.alreadyEnabled ? '✓ Already logged in' : '✓ Logged in');
      console.log('  - Unified Express backend: http://localhost:3000/gemini');
      return;
    }
  } catch (error) {
    console.error(`Unified backend login failed: ${error.message}`);
    return;
  }

  console.error('Gemini login requires the unified Express backend.');
  console.error('Run: npx cloud-pc-templates ai login runBackend');
}

module.exports = { checkAndLoginGemini };
