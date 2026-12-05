// @ts-check
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpError } from './http.mjs';

/** @typedef {Record<string, unknown>} Input */
/** @typedef {{skuId:string,productId:string,name:string,description:string,revision:number}} Sku */
/** @typedef {{productId:string,name:string,category:string,basicInfo:string,functions:string,uses:string,problemsSolved:string,sellingPoints:string,attachmentRefs:string[],status:string,revision:number,skus:Sku[]}} Product */
/** @typedef {{taskId:string,status:string,product?:Product,productOptions?:Product[],skuOptions?:Sku[],targetSkuId?:string,profileRevision?:number,sellingPoints?:string|string[]}} Lookup */
/** @param {number} status @param {string} code @param {string} message @param {Input} [details] */
function error(status, code, message, details = {}) {
  return new HttpError(status, message, { code, ...details });
}

/** @param {unknown} value @param {string} field @param {boolean} [required] */
function stringField(value, field, required = false) {
  if (value != null && typeof value !== 'string') throw error(422, 'INVALID_FIELD', '字段必须填写文本', { field });
  const text = value?.trim() ?? '';
  if (required && !text) throw error(422, 'FIELD_REQUIRED', '请补齐必填字段', { field });
  return text;
}

/** @param {unknown} value @param {string} field */
function stringList(value, field) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw error(422, 'INVALID_FIELD', '字段必须为文本列表', { field });
  }
  return value.map(item => item.trim()).filter(Boolean);
}

/** @param {Input} input @param {Product|Sku} current */
function checkRevision(input, current) {
  if (input.expectedRevision !== current.revision) {
    throw error(409, 'REVISION_CONFLICT', '资料已更新，请核对当前内容', { current });
  }
}

/** @template R @param {DatabaseSync} db @param {()=>R} work */
function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (cause) {
    db.exec('ROLLBACK');
    throw cause;
  }
}

// Other business modules own their migrations in the same database.
const migration = `
  CREATE TABLE ad_catalog_request (kind TEXT NOT NULL, requestId TEXT NOT NULL, body TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(kind,requestId));
  CREATE TABLE product (
    productId TEXT PRIMARY KEY, name TEXT NOT NULL, basicInfo TEXT NOT NULL DEFAULT '',
    functions TEXT NOT NULL, uses TEXT NOT NULL, problemsSolved TEXT NOT NULL, sellingPoints TEXT NOT NULL,
    attachmentRefs TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive','deleted'))
  );
  CREATE INDEX product_status_name ON product(status,name);
  CREATE TABLE sku (
    skuId TEXT PRIMARY KEY, productId TEXT NOT NULL REFERENCES product(productId),
    name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE(productId,name), UNIQUE(productId,skuId)
  );
  CREATE TABLE project_product_default (
    projectId TEXT NOT NULL, productId TEXT NOT NULL, selectedSkuId TEXT NOT NULL,
    PRIMARY KEY(projectId,productId), FOREIGN KEY(productId,selectedSkuId) REFERENCES sku(productId,skuId)
  );
  CREATE TABLE task (
    taskId TEXT PRIMARY KEY, projectId TEXT NOT NULL, productId TEXT REFERENCES product(productId),
    targetSkuId TEXT, status TEXT NOT NULL, inputJSON TEXT NOT NULL, snapshot TEXT,
    FOREIGN KEY(productId,targetSkuId) REFERENCES sku(productId,skuId)
  );
  CREATE INDEX task_project ON task(projectId,taskId);
  INSERT INTO ad_catalog_migration VALUES(1);
`;

/** @param {string} home Studio home, shared by the user's local projects. */
export function openCatalog(home) {
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(join(home, 'ad.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    transaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS ad_catalog_migration (version INTEGER PRIMARY KEY)');
      const row = db.prepare('SELECT max(version) AS version FROM ad_catalog_migration').get();
      const version = Number(row?.version ?? 0);
      if (version === 0) db.exec(migration);
      if (version <= 1)
        db.exec("ALTER TABLE product ADD COLUMN category TEXT NOT NULL DEFAULT ''; INSERT INTO ad_catalog_migration VALUES(2);");
      else if (version !== 2) throw new Error('Unsupported ad catalog schema version');
    });
  } catch (cause) {
    db.close();
    throw cause;
  }

  // A single SELECT reads the product and its SKU list from the same SQLite snapshot.
  /** @param {string} condition @param {...string} params @returns {Product[]} */
  function products(condition, ...params) {
    const rows = db.prepare(`SELECT p.*, coalesce((SELECT json_group_array(json_object(
      'skuId',s.skuId,'productId',s.productId,'name',s.name,'description',s.description,'revision',s.revision)
      ORDER BY s.name,s.skuId) FROM sku s WHERE s.productId=p.productId),'[]') AS skus
      FROM product p WHERE ${condition} ORDER BY p.name,p.productId`).all(...params);
    return rows.map(row => /** @type {Product} */ (/** @type {unknown} */ ({
      ...row, attachmentRefs: JSON.parse(String(row.attachmentRefs)), skus: JSON.parse(String(row.skus)),
    })));
  }
  /** @param {{includeInactive?:boolean}} [options] */
  function listProducts(options = {}) {
    return products(options.includeInactive === true ? '1' : "p.status='active'");
  }
  /** @param {string} id */
  function getProduct(id) {
    const [product] = products('p.productId=?', id);
    if (!product) throw error(404, 'PRODUCT_NOT_FOUND', '找不到商品档案', { productId: id });
    return product;
  }
  /** @param {string} id */
  function activeProduct(id) {
    const product = getProduct(id);
    if (product.status !== 'active') throw error(409, 'PRODUCT_UNAVAILABLE', '商品已停用或删除，请另选商品', { productId: id });
    return product;
  }

  /** @template R @param {string} kind @param {Input} input @param {()=>R} work */
  function write(kind, input, work) {
    return transaction(db, () => {
      const requestId = stringField(input.requestId, 'requestId');
      if (!requestId) return work();
      // All fields for these commands are scalars or ordered lists.
      const body = JSON.stringify(Object.fromEntries(Object.entries(input).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
      const prior = db.prepare('SELECT body,result FROM ad_catalog_request WHERE kind=? AND requestId=?').get(kind, requestId);
      if (prior) {
        if (prior.body !== body) throw error(409, 'REQUEST_CONFLICT', '同一请求标识已用于其他内容');
        return /** @type {R} */ (JSON.parse(String(prior.result)));
      }
      const result = work();
      db.prepare('INSERT INTO ad_catalog_request VALUES(?,?,?,?)').run(kind, requestId, body, JSON.stringify(result));
      return result;
    });
  }

  /** @param {Input} input */
  function saveProduct(input) {
    return write('saveProduct', input, () => {
      const id = stringField(input.productId, 'productId');
      const current = id ? activeProduct(id) : null;
      if (current) checkRevision(input, current);
      const value = { ...current, ...input };
      const name = stringField(value.name, 'name', true);
      const category = stringField(value.category, 'category');
      const basic = stringField(value.basicInfo, 'basicInfo');
      const functions = stringField(value.functions, 'functions');
      const uses = stringField(value.uses, 'uses');
      const problems = stringField(value.problemsSolved, 'problemsSolved');
      const selling = stringField(value.sellingPoints, 'sellingPoints', true);
      const attachments = JSON.stringify(stringList(value.attachmentRefs ?? [], 'attachmentRefs'));
      const productId = id || randomUUID();
      if (current) {
        db.prepare(`UPDATE product SET name=?,category=?,basicInfo=?,functions=?,uses=?,problemsSolved=?,sellingPoints=?,
          attachmentRefs=?,revision=revision+1 WHERE productId=?`).run(name,category,basic,functions,uses,problems,selling,attachments,id);
      } else {
        db.prepare(`INSERT INTO product(name,category,basicInfo,functions,uses,problemsSolved,sellingPoints,attachmentRefs,productId)
          VALUES(?,?,?,?,?,?,?,?,?)`).run(name,category,basic,functions,uses,problems,selling,attachments,productId);
      }
      return getProduct(productId);
    });
  }
  /** @param {Input} input */
  function saveSku(input) {
    return write('saveSku', input, () => {
      const product = activeProduct(stringField(input.productId, 'productId', true));
      const id = stringField(input.skuId, 'skuId');
      const current = product.skus.find(s => s.skuId === id);
      if (id && !current) throw error(404, 'SKU_NOT_FOUND', '该商品下找不到此规格');
      if (current) checkRevision(input, current);
      const name = stringField(input.name === undefined ? current?.name : input.name, 'name', true);
      const description = stringField(input.description === undefined ? current?.description : input.description, 'description');
      if (product.skus.some(s => s.skuId !== id && s.name === name)) {
        throw error(409, 'DUPLICATE_SKU_NAME', '同一商品中已有该名称的规格', { field: 'name' });
      }
      const skuId = id || randomUUID();
      if (current) db.prepare('UPDATE sku SET name=?,description=?,revision=revision+1 WHERE skuId=?').run(name, description, id);
      else db.prepare('INSERT INTO sku(skuId,productId,name,description) VALUES(?,?,?,?)').run(skuId, product.productId, name, description);
      return { skuId, productId: product.productId, name, description, revision: current ? current.revision+1 : 1 };
    });
  }
  /** @param {Input} input */
  function setProductStatus(input) {
    return write('setProductStatus', input, () => {
      const current = getProduct(stringField(input.productId, 'productId', true));
      checkRevision(input, current);
      const status = input.status;
      if (status !== 'inactive' && status !== 'deleted') throw error(422, 'INVALID_FIELD', '请选择停用或删除', { field: 'status' });
      if (status === current.status) return current;
      if (current.status === 'deleted') throw error(409, 'PRODUCT_UNAVAILABLE', '商品已删除');
      db.prepare('UPDATE product SET status=?,revision=revision+1 WHERE productId=?').run(status, current.productId);
      return getProduct(current.productId);
    });
  }
  /** @param {string} projectId @param {Input} input */
  function setDefaultSku(projectId, input) {
    return write('setDefaultSku/' + projectId, input, () => {
      const product = activeProduct(stringField(input.productId, 'productId', true));
      const skuId = stringField(input.skuId, 'skuId', true);
      if (!product.skus.some(s => s.skuId === skuId)) throw error(422, 'SKU_NOT_FOUND', '规格不属于此商品');
      db.prepare(`INSERT INTO project_product_default(projectId,productId,selectedSkuId) VALUES(?,?,?)
        ON CONFLICT(projectId,productId) DO UPDATE SET selectedSkuId=excluded.selectedSkuId`).run(projectId, product.productId, skuId);
      return { projectId, productId: product.productId, skuId };
    });
  }

  /** @param {string} projectId @param {string} taskId @param {Input} clues @returns {Lookup} */
  function resolve(projectId, taskId, clues) {
    const id = stringField(clues.productId, 'productId');
    const name = stringField(clues.productName, 'productName');
    const skuId = stringField(clues.skuId, 'skuId');
    const skuName = stringField(clues.skuName, 'skuName');
    let candidates;
    if (id) candidates = products('p.productId=?', id);
    else if (name) {
      candidates = products('p.name=?', name);
      if (!candidates.length) candidates = products("p.status='active' AND instr(p.name,?)>0", name);
    } else if (skuId) candidates = products('EXISTS (SELECT 1 FROM sku s WHERE s.productId=p.productId AND s.skuId=?)', skuId);
    else return { taskId, status: 'chooseProduct', productOptions: listProducts() };
    if (!candidates.length) return { taskId, status: 'productMissing' };
    const active = candidates.filter(p => p.status === 'active');
    if (!active.length) return { taskId, status: 'unavailable' };
    if (active.length > 1) return { taskId, status: 'chooseProduct', productOptions: active };
    const product = active[0];
    const { skus } = product;
    if (!skus.length) return { taskId, status: 'noSku', product, skuOptions: [] };
    let sku;
    if (skuId || skuName) {
      const exact = skus.filter(s => skuId ? s.skuId === skuId : s.name === skuName);
      const options = exact.length || skuId ? exact : skus.filter(s => s.name.includes(skuName));
      if (!options.length) return { taskId, status: 'skuMissing', product, skuOptions: skus };
      if (options.length > 1) return { taskId, status: 'chooseSku', product, skuOptions: options };
      sku = options[0];
    } else {
      const preference = db.prepare('SELECT selectedSkuId FROM project_product_default WHERE projectId=? AND productId=?').get(projectId, product.productId);
      sku = skus.find(s => s.skuId === preference?.selectedSkuId) ?? (skus.length === 1 ? skus[0] : undefined);
      if (!sku) return { taskId, status: 'chooseSku', product, skuOptions: skus };
    }
    const sellingPoints = Array.isArray(clues.sellingPoints)
      ? stringList(clues.sellingPoints, 'sellingPoints')
      : stringField(clues.sellingPoints, 'sellingPoints') || product.sellingPoints;
    return { taskId, status: 'resolved', product, targetSkuId: sku.skuId, profileRevision: product.revision, sellingPoints };
  }

  /** @param {string} projectId @param {Input} input */
  function lookupProduct(projectId, input) {
    const taskId = stringField(input.taskId, 'taskId') || randomUUID();
    return transaction(db, () => {
      const prior = db.prepare('SELECT * FROM task WHERE taskId=?').get(taskId);
      if (prior && prior.projectId !== projectId) throw error(404, 'TASK_NOT_FOUND', '当前项目中找不到此制作任务');
      /** @type {Input} */
      const clues = prior ? JSON.parse(String(prior.inputJSON)) : {};
      if ('productId' in input || 'productName' in input) {
        delete clues.productId;
        delete clues.productName;
      }
      if ('skuId' in input || 'skuName' in input) { delete clues.skuId; delete clues.skuName; }
      for (const key of ['productId','productName','skuId','skuName','request','existingScript','sellingPoints','focus']) {
        if (key in input) clues[key] = input[key];
      }
      if (prior?.status === 'resolved') {
        const snapshot = /** @type {Lookup} */ (JSON.parse(String(prior.snapshot)));
        if (getProduct(String(prior.productId)).status !== 'active') return { taskId, status: 'unavailable' };
        // A later change to a project's default cannot redirect this task.
        if (!('productId' in input || 'productName' in input || 'skuId' in input || 'skuName' in input)) return snapshot;
        const candidate = resolve(projectId, taskId, clues);
        if (candidate.targetSkuId !== prior.targetSkuId) throw error(409, 'TASK_SCOPE_FIXED', '需要其他规格时请新建制作任务');
        return snapshot;
      }
      const result = resolve(projectId, taskId, clues);
      const productId = result.product?.productId ?? null;
      const targetSkuId = result.targetSkuId ?? null;
      db.prepare(`INSERT INTO task(taskId,projectId,productId,targetSkuId,status,inputJSON,snapshot) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(taskId) DO UPDATE SET productId=excluded.productId,targetSkuId=excluded.targetSkuId,
        status=excluded.status,inputJSON=excluded.inputJSON,snapshot=excluded.snapshot`).run(
        taskId, projectId, productId,targetSkuId,result.status,JSON.stringify(clues),targetSkuId ? JSON.stringify(result) : null);
      return result;
    });
  }
  return { db, close: () => db.close(), listProducts, getProduct, saveProduct, saveSku, setProductStatus, lookupProduct, setDefaultSku };
}
