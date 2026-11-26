const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const privateKeyPath = path.join(__dirname, '../keys/private_key.pem');

if (!fs.existsSync(privateKeyPath)) {
  console.error('❌ Error: No se encuentra private_key.pem en la carpeta keys/.');
  process.exit(1);
}

const privateKey = fs.readFileSync(privateKeyPath, 'utf8');

console.log('=== Generador de Licencias ===\\n');

rl.question('Introduce el Machine ID del cliente (ej. d9c8...): ', (machineId) => {
  rl.question('Introduce la fecha de expiración (YYYY-MM-DD): ', (dateStr) => {

    if (!machineId || !dateStr) {
      console.error('❌ Error: Ambos campos son obligatorios.');
      process.exit(1);
    }

    const expirationDate = new Date(`${dateStr}T23:59:59.999Z`);
    if (isNaN(expirationDate.getTime())) {
      console.error('❌ Error: Fecha inválida. Usa el formato YYYY-MM-DD.');
      process.exit(1);
    }

    const payload = {
      machineId: machineId.trim(),
      expirationDate: expirationDate.toISOString()
    };

    const payloadString = JSON.stringify(payload);

    // Firmar con RSA-SHA256
    const sign = crypto.createSign('SHA256');
    sign.update(payloadString);
    sign.end();
    const signature = sign.sign(privateKey, 'base64');

    const licenseData = {
      ...payload,
      signature
    };

    const outputPath = path.join(__dirname, '../../license.key');
    fs.writeFileSync(outputPath, JSON.stringify(licenseData, null, 2));

    console.log(`\\n✅ Licencia generada exitosamente en: ${outputPath}`);
    console.log(`Válida hasta: ${expirationDate.toISOString()}`);
    console.log(`Vinculada al hardware: ${machineId}\\n`);

    rl.close();
  });
});
