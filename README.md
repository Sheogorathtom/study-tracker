# Study Tracker

Учёт учебного времени: таймер, Pomodoro, цели на неделю, графики. Данные хранятся в профиле и доступны с любого устройства.

## Как устроено

| Часть | Что делает |
| --- | --- |
| GitHub Pages | Отдаёт файлы сайта по ссылке |
| Firebase Authentication | Вход через Google |
| Cloud Firestore | База данных, где лежат предметы и занятия каждого профиля |

| Файл | Содержимое |
| --- | --- |
| `index.html` | Страница и вся логика трекера |
| `cloud.js` | Вход и синхронизация с базой |
| `firebase-config.js` | Адрес твоего проекта Firebase |
| `firestore.rules` | Правила: доступ даёт владелец, каждый видит только свои данные |

## Подключить Firebase (один раз)

1. Открой <https://console.firebase.google.com>, создай проект (Google Analytics не нужна, тариф Spark бесплатный).
2. **Authentication** → Get started → **Sign-in method** → Google → Enable → Save.
3. **Authentication** → **Settings** → **Authorized domains** → Add domain → `sheogorathtom.github.io`.
4. **Firestore Database** → Create database → production mode → выбери регион (потом его не изменить).
5. **Firestore Database** → **Rules** → вставь содержимое `firestore.rules`, замени `owner@example.com` на свою почту → Publish.
6. **Project settings** (шестерёнка) → **Your apps** → значок `</>` → зарегистрируй приложение без Firebase Hosting → скопируй объект `firebaseConfig`.
7. В `firebase-config.js` замени `null` на этот объект:

```js
window.FIREBASE_CONFIG = {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  appId: "..."
};
```

Эти значения не секретные: они лишь указывают, к какому проекту обращаться. Доступ к данным ограничивают вход и правила из шага 5.

## Дать или забрать доступ

1. Новый человек входит через Google и нажимает **Request access**.
2. Владелец открывает на сайте кнопку **Requests** рядом со своим профилем и нажимает **Allow** или **Decline**. Число в скобках показывает, сколько заявок ждёт.
3. После **Allow** сайт у человека откроется сам.

Забрать доступ: **Requests** → **Remove access**. Данные человека останутся в базе и снова откроются, если вернуть доступ. Уведомлений на почту нет, заявки видны только на сайте.

### Кто владелец

Почта владельца записана в правилах Firestore, в `isOwner()`. В этом репозитории только пример (`owner@example.com`): он публичный, поэтому настоящую почту впиши **только в консоли Firebase** (**Firestore Database** → **Rules** → **Publish**), строчными буквами. Если заново копируешь `firestore.rules`, снова впиши свою почту.

## Перенести старые данные

В старом файле нажми **Export backup**, на сайте войди в профиль и открой **Settings** → **Backup** → **Import**. Импорт заменяет текущие данные профиля.

## Обновить сайт

Измени файлы и отправь их в ветку `main`: GitHub Pages обновится сам через минуту-две.
