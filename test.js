// async function loopAllCodes() {
//   const input = document.querySelector('._codeInputField_1b0yp_143 input');
//   const nativeSetter = Object.getOwnPropertyDescriptor(
//     window.HTMLInputElement.prototype,
//     'value',
//   ).set;

//   for (let i = 0; i <= 99999; i++) {
//     // 5-digit range
//     const code = String(i).padStart(5, '0'); // 5-digit padding
//     nativeSetter.call(input, code);
//     input.dispatchEvent(new Event('input', { bubbles: true }));

//     // Wait 1ms between iterations – still fast enough to see changes
//     await new Promise((resolve) => setTimeout(resolve, 3));

//     if (i % 1000 === 0) console.log(`Progress: ${code}`);
//   }
//   console.log('Done!');
// }

// loopAllCodes();
