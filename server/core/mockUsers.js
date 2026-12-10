'use strict';
/** Usuários do modo demonstração (senha 1234). Espelham campos nativos de OUSR (language = OUSR.Language). */
module.exports = {
  requisitante: { userCode: 'requisitante', userName: 'Ana Requisitante', internalKey: 10, email: 'ana@demo.com', department: 1, superuser: false },
  aprovador: { userCode: 'aprovador', userName: 'Carlos Diretor', internalKey: 11, email: 'carlos@demo.com', department: 2, superuser: true },
  comprador: { userCode: 'comprador', userName: 'Diego Comprador', internalKey: 13, email: 'diego@demo.com', department: 4, superuser: false },
  almoxarife: { userCode: 'almoxarife', userName: 'Rafael Almoxarifado', internalKey: 14, email: 'rafael@demo.com', department: 5, superuser: false },
  comercial: { userCode: 'comercial', userName: 'Bruna Comercial', internalKey: 12, email: 'bruna@demo.com', department: 3, superuser: false },
  // idioma do cadastro do usuário no B1 (OUSR.Language): os demais usam português
  buyer: { userCode: 'buyer', userName: 'John Buyer', internalKey: 15, email: 'john@demo.com', department: 4, superuser: false, language: 'en' },
  compras: { userCode: 'compras', userName: 'Lucía Compras', internalKey: 16, email: 'lucia@demo.com', department: 4, superuser: false, language: 'es' }
};
