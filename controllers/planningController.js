const planning = require('../models/planningModel');
const employees = require('../models/rhModel');
const { ok } = require('../utils/apiResponse');

async function getDailyPlanning(req, res) {
  return ok(res, await planning.getDailyPlanning(req.query.date, req.query.category));
}

async function saveDailyPlanning(req, res) {
  const { date, category, assignments } = req.body || {};
  return ok(res, await planning.saveDailyPlanning({ date, category, assignments, userId: req.user?.id_admin }));
}

async function listPlanningEmployees(req, res) {
  const result = await employees.listEmployees({ status: 'ACTIF', page: 1, limit: 100, orderBy: '`last_name` ASC, `first_name` ASC' });
  return ok(res, result.rows.map(({ id, first_name, last_name }) => ({ id, first_name, last_name })), result.meta);
}

module.exports = { getDailyPlanning, saveDailyPlanning, listPlanningEmployees };
