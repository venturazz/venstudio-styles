# How Hermes actually works

> Written on the Hermes host (the VPS container that runs the agent), 29 November 2026, by reading
> `/opt/hermes` and `/opt/data` directly: source, config, the session store, and one finished render.
> Every number in it was measured on that machine rather than quoted from documentation. The body is
> in Indonesian because it was written for the studio's author; the mechanics are not language
> specific.
>
> Two things in it are meant to be reused as tooling rather than admired: the measurement loop
> (sections 4 and 5) and the still harness in `tools/still-harness.mjs` + `tools/silhouette.mjs`.
> The host paths in the text (`/opt/hermes`, `/opt/data/voxel-plane`) are facts about where the work
> happened, not instructions for the repo.


Catatan studi, 29 November 2026. Semua klaim di bawah diperiksa langsung di mesin ini:
source `/opt/hermes` (Python 3.14 venv, `HERMES_HOME=/opt/data`), config `/opt/data/config.yaml`
(129 KB), state `/opt/data/state.db` (962 MB), dan satu proyek nyata `/opt/data/voxel-plane`.
Tidak ada yang dikutip dari dokumentasi pemasaran.

---

## 0. Ringkasnya satu paragraf

Hermes adalah satu proses gateway yang memegang satu objek `AIAgent` per sesi
(`run_agent.py:214`), lalu menjalankan loop: kirim konteks ke model → model menjawab dengan
tool call → Hermes mengeksekusi tool itu → hasilnya masuk kembali ke konteks → ulangi, sampai
`max_turns` habis atau model berhenti memanggil tool. Tidak ada planner terpisah, tidak ada
validator semantik, tidak ada fase "mengkritik diri sendiri". **Mutu datang dari tool result
yang keras** — error, exit code, ukuran file, angka yang diukur. Model hanya sebaik bukti yang
ditaruh di depannya pada putaran sebelumnya.

---

## 1. Bentuk runtime

- Container s6: `/opt/hermes/docker/main-wrapper.sh gateway run`, supervisi `s6-supervise main-hermes`.
- Dua proses hidup bersamaan: `dashboard --port 9119` (pid 140) dan `gateway run --replace` (pid 161).
  Yang menjawab Telegram adalah gateway; dashboard hanya panel admin.
- Konfigurasi `config.yaml` dibaca ulang per request (invalidasi mtime/size). **Source code tidak** —
  perubahan `.py` butuh restart service, sedangkan perubahan config tidak.
- Sesi dan transkrip di `state.db` (SQLite + FTS5). Ini yang membuat `/resume` dan pencarian sesi mungkin.

## 2. Satu turn, dan di mana ia berhenti

| Batas | Nilai di mesin ini | Sumber |
|---|---|---|
| turn per pesan | `max_turns: 150` | `config.yaml` → `agent` |
| tool call per `execute_code` | 50, timeout 300 s | `code_execution` |
| guardrail | warning di 2 exact / 3 same-tool / 2 no-progress failure; hard stop 5/8/5 (hanya non-interaktif) | `tool_loop_guardrails` |
| kompresi | ambang 0.5, target 0.2, `protect_last_n: 30` | `compression` |
| iterasi subagent | 250 | `delegation` |

Poin pentingnya: Hermes tidak berhenti karena "sadar salah". Ia berhenti karena lingkungan
menolak dengan cara yang sama berulang kali (`same_tool_failure`), atau karena anggaran turn habis.
Itu artinya kualitas bukan sifat model — ia sifat lingkungan yang memberi umpan balik.

Eksekusi tool ada di `agent/turn_tool_round.py:49` (`run_tool_round`) dan
`agent/tool_executor.py` (jalur concurrent dan sequential). Ada 303 modul di `/opt/hermes/tools/`.

## 3. Tiga memori yang sering dikira satu

**a. Memori persona** — `/opt/data/memories/MEMORY.md` dan `USER.md`, batas keras 2.200 dan
1.375 karakter, disuntik ke setiap turn. Karena keras, isinya harus fakta yang berlaku di semua
sesi; prosedur tidak muat di sini.

**b. Skill** — katalog `nama: deskripsi` dirender ke blok `<available_skills>` di system prompt
(`agent/prompt_builder.py:_render_skills_index`). Isi SKILL.md **tidak** ikut; ia baru dibaca saat
`skill_view(name)` dipanggil (`tools/skills_tool.py:592`). Jadi skill yang tidak dipanggil
memberi pengaruh nol, dan skill yang deskripsinya tidak menyebut kata kunci tugas tidak akan
pernah dipanggil.

Blok katalog itu sengaja dibuat byte-stabil: ada snapshot manifest berbasis mtime+size
(`prompt_builder.py:1111`–`1140`) dan `agent/skills_index_delta.py`, supaya prompt caching tidak
runtuh setiap kali ada file skill tersentuh. Ini alasan teknis kenapa menambah skill di tengah
sesi tidak mengubah perilaku sesi yang sedang berjalan.

**c. Transkrip** — pesan di `state.db`, dipangkas kompresi saat melewati 50% konteks. Tidak ada
"ingat semuanya"; ada ringkasan yang dipertahankan dan 30 pesan terakhir yang dilindungi.

## 4. Studi kasus: kenapa video voxel itu bisa jadi

`/opt/data/voxel-plane` — 1920×1080, 30 fps, 22,0 detik, 6.352 brick, render 660 frame dalam
346 detik (`out/render.log`). Yang membuatnya bisa dikerjakan dengan benar bukan modelnya, tapi
tiga hal di lingkungan:

1. **Determinisme.** `web/scene.js` mengekspor `frame(t)` murni — tidak ada `Date.now()`, tidak
   ada animation loop. Frame ke-513 hari ini identik dengan frame ke-513 besok. Tanpa ini, tidak
   ada yang bisa dibandingkan, dan "perbaiki landing" jadi menebak.
2. **Alat ukur, bukan mata.** `silhouette(t)` mengecat pesawat magenta, membaca balik pixel, dan
   melaporkan bbox layar yang sebenarnya — bukan bounding box 3D yang selalu kebesaran.
   `screenBox(t)` memproyeksikan 8 sudut ke ruang layar. `render.mjs probe <t> <expr>` menjalankan
   ekspresi di halaman yang hidup dan mencetak JSON. Jadi "pesawat keluar frame" adalah angka,
   bukan kesan.
3. **Iterasi tetap.** `render.mjs stills 4 8 12` → JPEG per detik → folder `preview/` berisi 20+
   still dan contact sheet. Satu perubahan, satu still, satu perbandingan.

Yang **tidak** ada di proyek itu: fase Muse mengkritik diri sendiri, pemilihan ide dengan skor,
atau validator yang memeriksa JSON akhir sebagai satu-satunya gerbang. Kualitasnya datang dari
loop ukur → lihat → perbaiki satu hal.

## 5. Apa yang benar-benar mempengaruhi hasil

1. **Lingkungan yang bisa diukur.** Probe, still, log angka. Tanpa ini, model hanya bisa percaya diri.
2. **Determinisme.** Seed tetap, tanpa wall-clock, tanpa `Math.random()` di jalur render.
3. **Skill yang menyimpan jebakan, bukan teori.** `real-voxel-game-assets` 17,5 KB isinya:
   bind-pose harus di-bake, UV di-flip, Blitz3D left-handed, skala 1/10 blok, checklist "no black
   ground". Itu jam kerja yang tidak perlu diulang, dan tidak bisa ditebak model.
4. **Batas keras** (2.200 char memori, 150 turn, 50 tool call, 300 s) memaksa keputusan, bukan
   menimbun konteks.
5. **Model.** Penting, tapi terakhir. Model yang sama dengan lingkungan tanpa alat ukur menghasilkan
   video yang tampak benar sampai ada yang memperbesar satu frame.

## 6. Konsekuensi untuk usulan "mode agent" Muse

- Agent mode tanpa instrumen = kritik tanpa bukti. Di Hermes, agent yang sama bekerja karena
  `probe` dan `silhouette` ada. Kalau Muse hanya menulis tiga kritik lalu memilih, tidak ada satu
  pun klaim yang bisa diverifikasi.
- Mengirim SKILL.md bukan mengirim kemampuan. Yang perlu sampai ke Muse bukan teks prosedur,
  melainkan **cara mengukur**: cara membekukan satu frame, cara membaca balik hasilnya, cara
  membandingkan dua run.
- Story guidance menambah permintaan yang bisa dinilai. Craft note memberi kosakata. Tapi tanpa
  still gate, keduanya tidak ada yang memverifikasi.
- Batas keras lebih berguna daripada aturan. "Jangan mengarang link" tidak bisa ditegakkan;
  "sourced hanya sah kalau URL itu benar-benar difetch di run ini, tercatat url+waktu+sha256"
  bisa.

## 7. Angka yang layak diingat

- 51 skill terdaftar, 132 file SKILL.md; katalog hanya `nama: deskripsi`, isi dibaca on demand.
- Memori: 2.200 char (`MEMORY.md`) + 1.375 char (`USER.md`), disuntik tiap turn.
- Loop: 150 turn, guardrail 5/8/5, kompresi di 50% dengan 30 pesan terakhir dilindungi.
- Voxel: 6.352 brick, 660 frame, 346 s render, 22,0 s output, 0 dependensi waktu.