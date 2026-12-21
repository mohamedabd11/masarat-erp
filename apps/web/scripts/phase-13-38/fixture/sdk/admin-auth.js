const accounts={
  'synthetic-aa-owner':{uid:'uaa',agencyId:'aa',role:'owner'},
  'synthetic-aa-peer':{uid:'upaa',agencyId:'aa',role:'owner'},
  'synthetic-bb-owner':{uid:'ubb',agencyId:'bb',role:'owner'},
  'synthetic-aa-viewer':{uid:'uvaa',agencyId:'aa',role:'viewer'},
  'synthetic-aa-disabled':{uid:'udaa',agencyId:'aa',role:'owner'},
  'synthetic-cc-owner':{uid:'ucc',agencyId:'cc',role:'owner'},
};
export const getAuth=()=>({
  async verifyIdToken(token){if(!accounts[token])throw Error('Unknown synthetic token');return {...accounts[token]};},
  async getUser(uid){const user=Object.values(accounts).find(x=>x.uid===uid);if(!user)throw Error('Unknown synthetic user');return {uid,customClaims:{agencyId:user.agencyId,role:user.role}};},
});
