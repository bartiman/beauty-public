/**
 * Слой доступа к данным (модели) — ЗАГОТОВКА.
 *
 * Тонкие функции поверх пула pg для работы с таблицами схемы core и логом
 * logs.message_log. В каркасе представлены как заготовки без бизнес-логики.
 * Реэкспорт для удобного импорта из сервисов и роутов.
 */
export * as masterModel from './master.js';
export * as clientModel from './client.js';
export * as procedureModel from './procedure.js';
export * as procedureTemplateModel from './procedureTemplate.js';
export * as slotModel from './slot.js';
export * as notificationModel from './notification.js';
export * as messageLogModel from './messageLog.js';
export * as cascadeSettingsModel from './cascadeSettings.js';
