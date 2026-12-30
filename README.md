# Draw & Guess Multiplayer

Game tebak gambar real-time untuk 2 pemain, responsif untuk HP dan PC.

## Fitur
- Buat room / gabung memakai kode 6 karakter
- Pemain yang menggambar menentukan kata rahasia
- Canvas menggambar dengan mouse atau layar sentuh
- Warna, ukuran kuas, penghapus, undo, bersihkan
- Tebakan real-time, skor +10 saat benar, pergantian giliran
- Timer 60 detik

## Setup Firebase
1. Buka https://console.firebase.google.com/ dan buat project.
2. Tambahkan aplikasi Web (ikon `</>`).
3. Salin konfigurasi Firebase ke `firebase-config.js`.
4. Di Firebase Console buka **Build → Realtime Database → Create Database**.
5. Pilih lokasi database yang dekat, misalnya Singapore jika tersedia.
6. Buka tab **Rules**, lalu untuk uji coba lokal gunakan isi `database.rules.json` dan klik Publish.
7. Jalankan web melalui server lokal (jangan buka `index.html` langsung karena memakai JavaScript module).

> PENTING: Rules pada file ini hanya untuk prototipe/uji coba. `.read: true` dan `.write: true` membuat database terbuka. Jangan gunakan untuk publik. Sebelum deploy, tambahkan Firebase Authentication, validasi keanggotaan room, pembatasan field, dan rules yang aman.

## Jalankan di Termux
```bash
pkg update
pkg install nodejs
cd draw-and-guess
npx serve .
```
Buka alamat localhost yang ditampilkan. Untuk dimainkan dari HP berbeda atau internet, deploy ke Firebase Hosting / layanan hosting statis setelah konfigurasi Firebase selesai.

## Catatan prototipe
- Maksimal dua pemain per room.
- Host menentukan kata rahasia dan menggambar.
- Setelah tebakan benar atau timer habis, giliran berpindah ke pemain lain.
- Sinkronisasi gambar memakai Firebase Realtime Database. Untuk penggunaan publik, sebaiknya pindahkan operasi sensitif ke backend tepercaya dan pasang aturan keamanan yang ketat.
