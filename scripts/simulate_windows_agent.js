const axios = require('axios');
const FormData = require('form-data');
const fs = require('fs');
const path = require('path');

const API_UPLOAD_URL = process.env.API_UPLOAD_URL || 'http://localhost:3000/api/documents/upload';
const TENANT_ID = process.env.TENANT_ID || '82e9b7c2-0521-4f2f-be82-3621e99029b6';
const NUM_AGENTS = 5;
const DOCS_PER_AGENT = 4;
const UPLOAD_INTERVAL_MS = 1000;

// Genera un PDF falso muy simple (solo para pasar la validación del Magic Number %PDF)
function generateFakePdf(agentId, docIndex) {
  const filePath = path.join(__dirname, `test_${agentId}_${docIndex}.pdf`);
  // Magic bytes %PDF-1.4 followed by some dummy content
  const content = `%PDF-1.4\n%Mock PDF for Stress Test\nAgent: ${agentId}\nDoc: ${docIndex}`;
  fs.writeFileSync(filePath, content);
  return filePath;
}

async function simulateAgentUpload(agentId, docIndex) {
  const filePath = generateFakePdf(agentId, docIndex);
  const filename = path.basename(filePath);

  console.log(`[${agentId}] Preparando envío de ${filename}...`);

  const form = new FormData();
  form.append('pdf', fs.createReadStream(filePath));
  form.append('filename', filename);
  form.append('originPc', agentId);

  try {
    const response = await axios.post(API_UPLOAD_URL, form, {
      headers: {
        ...form.getHeaders(),
        'X-Tenant-Id': TENANT_ID
      }
    });
    console.log(`[${agentId}] ✔ Éxito al subir ${filename}: ${response.status}`);
  } catch (error) {
    if (error.response) {
      console.error(`[${agentId}] ❌ Error del servidor (${filename}): ${error.response.status} - ${JSON.stringify(error.response.data)}`);
    } else {
      console.error(`[${agentId}] ❌ Error de red (${filename}): ${error.message}`);
    }
  } finally {
    // Cleanup fake file
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}

async function runStressTest() {
  console.log('======================================================');
  console.log('🚀 Iniciando Stress Test del Backend');
  console.log(`Objetivo: ${NUM_AGENTS} PCs concurrentes enviando ${DOCS_PER_AGENT} documentos cada uno`);
  console.log('======================================================\n');

  const promises = [];

  for (let i = 0; i < NUM_AGENTS; i++) {
    const agentId = `MAC-${i + 1}`;
    for (let j = 0; j < DOCS_PER_AGENT; j++) {
      // Add slight random delay to simulate concurrent network jitter
      const delay = Math.random() * UPLOAD_INTERVAL_MS;
      promises.push(
        new Promise(resolve => setTimeout(resolve, delay))
          .then(() => simulateAgentUpload(agentId, j + 1))
      );
    }
  }

  await Promise.all(promises);

  console.log('\n✅ Stress Test Completado.');
}

runStressTest();
