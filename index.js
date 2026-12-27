require('dotenv').config();
require('ffmpeg-static');
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, PermissionsBitField, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { joinVoiceChannel, getVoiceConnection, createAudioPlayer, createAudioResource, NoSubscriberBehavior } = require('@discordjs/voice');
const googleTTS = require('google-tts-api');
const mongoose = require('mongoose');

// --- CONEXIÓN A LA BASE DE DATOS (NUBE) ---
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('¡Conectado a la base de datos de MongoDB con éxito!'))
    .catch(err => console.error('Error conectando a MongoDB:', err));

// --- ESQUEMAS DE MEMORIA INMORTAL ---
const UserDataSchema = new mongoose.Schema({
    userId: String,
    names: [{ name: String, date: Number }],
    avatars: [{ url: String, date: Number }],
    afk: { reason: String, timestamp: Number, isAfk: { type: Boolean, default: false } }
});
const UserData = mongoose.model('UserData', UserDataSchema);

const ServerDataSchema = new mongoose.Schema({
    guildId: String,
    welcomeChannel: String,
    ticketCategory: String,
    prefix: { type: String, default: '$' } 
});
const ServerData = mongoose.model('ServerData', ServerDataSchema);

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences 
    ]
});

const player = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Pause }
});

// Memorias temporales
const giveaways = new Map();
const snipes = new Map();

function formatTimeAFK(ms) {
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds} seconds`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} minute${minutes !== 1 ? 's' : ''}`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''}`;
    const days = Math.floor(hours / 24);
    return `${days} day${days !== 1 ? 's' : ''}`;
}

// --- EVENTO ESPÍA DE MENSAJES BORRADOS (SNIPE) ---
client.on('messageDelete', message => {
    if (message.partial || (message.author && message.author.bot)) return;
    
    snipes.set(message.channel.id, {
        content: message.content,
        author: message.author,
        image: message.attachments.first() ? message.attachments.first().proxyURL : null,
        timestamp: Date.now()
    });
});

// --- EVENTO ESPÍA: GUARDAR NOMBRES Y AVATARES EN LA NUBE ---
client.on('userUpdate', async (oldUser, newUser) => {
    if (oldUser.username !== newUser.username) {
        await UserData.findOneAndUpdate(
            { userId: newUser.id },
            { $push: { names: { name: oldUser.username, date: Date.now() } } },
            { upsert: true, new: true }
        );
    }
    if (oldUser.displayAvatarURL() !== newUser.displayAvatarURL()) {
        await UserData.findOneAndUpdate(
            { userId: newUser.id },
            { $push: { avatars: { url: oldUser.displayAvatarURL({ size: 1024, extension: 'png', forceStatic: false }), date: Date.now() } } },
            { upsert: true, new: true }
        );
    }
});

// --- EVENTO DE BIENVENIDAS DESDE LA NUBE ---
client.on('guildMemberAdd', async member => {
    const serverData = await ServerData.findOne({ guildId: member.guild.id });
    if (!serverData || !serverData.welcomeChannel) return;

    const canalBienvenida = member.guild.channels.cache.get(serverData.welcomeChannel);
    if (!canalBienvenida) return; 

    const embedBienvenida = new EmbedBuilder()
        .setColor('#5865F2') 
        .setDescription(`**Ha ingresado un nuevo pendejo**\n\n**/skokka**\nvc ㅤㅤㅤㅤActivos **<#1550339180465225809> <#1550326588988719135> **\nDisfruta el server\n\n<@${member.id}> <:13858858839446651201:1550357915641053235>`)
        .setImage('https://cdn.discordapp.com/attachments/1550326588988719138/1550357314031321200/file_00000000611c820eaeff89f84ce2add0.png?ex=6aae0a43&is=6aacb8c3&hm=229785e046ba2d63c1a4a8282aaadddffa490d442f1dd5101bd6b0915d29f3d5&'); 

    canalBienvenida.send({ embeds: [embedBienvenida] }).catch(console.error);
});

// --- COMANDOS SLASH ---
const commands = [
    new SlashCommandBuilder().setName('join').setDescription('Me uno a tu vc y no me salgo.'),
    new SlashCommandBuilder().setName('leave').setDescription('Me desconecto del vc.'),
    new SlashCommandBuilder()
        .setName('tts')
        .setDescription('Leo un mensaje en voz alta en el canal de voz.')
        .addStringOption(option => option.setName('mensaje').setDescription('Lo que quieres que diga').setRequired(true)),
    new SlashCommandBuilder().setName('stage_up').setDescription('Me conecto al Stage.'),
    new SlashCommandBuilder().setName('stage_down').setDescription('Me bajo a la audiencia.'),
    new SlashCommandBuilder()
        .setName('mute_all')
        .setDescription('Mutea a todos en el vc (Requiere permisos).')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.MuteMembers),
    new SlashCommandBuilder()
        .setName('unmute_all')
        .setDescription('Quita muteo a todos en el vc (Requiere permisos).')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.MuteMembers),
    new SlashCommandBuilder()
        .setName('sorteo')
        .setDescription('Abre el panel para crear un nuevo sorteo (Giveaway).')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageEvents),
    new SlashCommandBuilder()
        .setName('reroll')
        .setDescription('Elige un nuevo ganador para un sorteo finalizado.')
        .addStringOption(option => option.setName('id').setDescription('El ID del sorteo').setRequired(true))
        .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageEvents),
    new SlashCommandBuilder()
        .setName('wlc')
        .setDescription('Configura el canal de bienvenidas para este servidor.')
        .addChannelOption(option => option.setName('canal').setDescription('El canal de bienvenidas.').setRequired(true))
        .setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild)
];

client.once('ready', async () => {
    console.log(`¡Conectado como ${client.user.tag}!`);

    // --- REINICIO MASIVO DE PREFIJOS A '$' EN TODOS LOS SERVIDORES ---
    try {
        const resultado = await ServerData.updateMany({}, { $set: { prefix: '$' } });
        console.log(`¡Prefijos restablecidos a '$' en ${resultado.modifiedCount} servidores!`);
    } catch (e) {
        console.error("Error al resetear prefijos:", e);
    }

    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
        console.log('Comandos Slash listos.');
    } catch (error) {
        console.error(error);
    }
});

client.on('interactionCreate', async interaction => {
    
    // --- LÓGICA DE TICKETS ---
    if (interaction.isButton() && interaction.customId === 'create_ticket') {
        const serverData = await ServerData.findOne({ guildId: interaction.guild.id });
        
        if (!serverData || !serverData.ticketCategory) {
            return interaction.reply({ content: '<a:eao:1530361045066055790> El sistema de tickets no está configurado correctamente.', ephemeral: true });
        }

        const category = interaction.guild.channels.cache.get(serverData.ticketCategory);
        if (!category) {
            return interaction.reply({ content: '<a:eao:1530361045066055790> La categoría asignada para los tickets ya no existe.', ephemeral: true });
        }

        try {
            const ticketChannel = await interaction.guild.channels.create({
                name: `ticket-${interaction.user.username}`,
                type: ChannelType.GuildText,
                parent: category.id,
                permissionOverwrites: [
                    {
                        id: interaction.guild.id, 
                        deny: [PermissionsBitField.Flags.ViewChannel],
                    },
                    {
                        id: interaction.user.id, 
                        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.AttachFiles],
                    },
                    {
                        id: client.user.id, 
                        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageChannels],
                    }
                ]
            });

            await interaction.reply({ content: `🎟️ Ticket creado exitosamente: ${ticketChannel}`, ephemeral: true });

            const embedInside = new EmbedBuilder()
                .setTitle('Sistema de Soporte | /skokka')
                .setDescription(`¡Hola ${interaction.user}! Un miembro del staff te atenderá pronto.\nDescribe tu problema aquí abajo.\n\nPara cerrar este ticket, pulsa el botón rojo.`)
                .setColor('#2b2d31');
            
            const closeRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('close_ticket')
                    .setLabel('Cerrar Ticket')
                    .setEmoji('🔒')
                    .setStyle(ButtonStyle.Danger)
            );

            await ticketChannel.send({ content: `<@${interaction.user.id}>`, embeds: [embedInside], components: [closeRow] });
        } catch (error) {
            interaction.reply({ content: '<a:eao:1530361045066055790> Hubo un error al crear tu ticket. Probablemente me falten permisos.', ephemeral: true });
        }
    }

    if (interaction.isButton() && interaction.customId === 'close_ticket') {
        await interaction.reply('🔒 Cerrando este ticket en 5 segundos...');
        setTimeout(() => {
            interaction.channel.delete().catch(()=>{});
        }, 5000);
    }

    // --- LÓGICA DE SORTEOS ---
    if (interaction.isModalSubmit() && interaction.customId === 'sorteo_modal') {
        const duracionStr = interaction.fields.getTextInputValue('duracion').toLowerCase();
        const ganadoresCount = parseInt(interaction.fields.getTextInputValue('ganadores')) || 1;
        const premio = interaction.fields.getTextInputValue('premio');
        const descripcion = interaction.fields.getTextInputValue('descripcion');

        let ms = 60000; 
        if (duracionStr.includes('m')) ms = parseInt(duracionStr) * 60000;
        else if (duracionStr.includes('h')) ms = parseInt(duracionStr) * 3600000;
        else if (duracionStr.includes('d')) ms = parseInt(duracionStr) * 86400000;
        else ms = parseInt(duracionStr) * 60000; 

        const endTime = Date.now() + ms;

        const embed = new EmbedBuilder()
            .setTitle(`🎉 Sorteo: ${premio}`)
            .setDescription(`${descripcion ? descripcion + '\n\n' : ''}<a:TP_whitearrow:1495072756876972032> **Termina:** <t:${Math.floor(endTime / 1000)}:R>\n<a:TP_whitearrow:1495072756876972032> **Host:** ${interaction.user}\n<a:TP_whitearrow:1495072756876972032> **Ganadores:** ${ganadoresCount}\n<a:TP_whitearrow:1495072756876972032> **Participantes:** 0`)
            .setColor('#5865F2');

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('participar_sorteo').setLabel('Participar').setStyle(ButtonStyle.Success).setEmoji('🎉'),
            new ButtonBuilder().setCustomId('ver_participantes').setLabel('Ver Participantes').setStyle(ButtonStyle.Secondary).setEmoji('👥')
        );

        await interaction.reply({ content: '<a:Tic:1495072769820332226> Sorteo creado con éxito.', ephemeral: true });
        const gwMessage = await interaction.channel.send({ embeds: [embed], components: [row] });

        giveaways.set(gwMessage.id, { message: gwMessage, participants: new Set(), winnersCount: ganadoresCount, prize: premio, description: descripcion, host: interaction.user, endTime: endTime, ended: false });

        setTimeout(async () => {
            const gw = giveaways.get(gwMessage.id);
            if (!gw || gw.ended) return;
            gw.ended = true;

            const participantsArray = Array.from(gw.participants);
            let winners = [];
            if (participantsArray.length > 0) {
                const shuffled = participantsArray.sort(() => 0.5 - Math.random());
                winners = shuffled.slice(0, gw.winnersCount);
            }

            const endedEmbed = new EmbedBuilder()
                .setTitle(`🎉 Sorteo Finalizado: ${premio}`)
                .setDescription(`${descripcion ? descripcion + '\n\n' : ''}<a:TP_whitearrow:1495072756876972032> **Terminó:** <t:${Math.floor(Date.now() / 1000)}:R>\n<a:TP_whitearrow:1495072756876972032> **Host:** ${gw.host}\n<a:TP_whitearrow:1495072756876972032> **Entradas:** ${gw.participants.size}\n<a:TP_whitearrow:1495072756876972032> **Ganadores:** ${winners.length > 0 ? winners.map(w => `<@${w}>`).join(', ') : 'Nadie participó :('}`)
                .setColor('#2b2d31')
                .setFooter({ text: `ID del Sorteo: ${gwMessage.id}` });

            const disabledRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('participar_sorteo').setLabel('Finalizado').setStyle(ButtonStyle.Secondary).setDisabled(true),
                new ButtonBuilder().setCustomId('ver_participantes').setLabel('Ver Participantes').setStyle(ButtonStyle.Secondary)
            );

            await gwMessage.edit({ embeds: [endedEmbed], components: [disabledRow] }).catch(()=>{});

            if (winners.length > 0) await gwMessage.reply(`🎉 ¡Felicidades ${winners.map(w => `<@${w}>`).join(', ')}! Ganaste(n) **${premio}**.\n*(Usa \`/reroll id:${gwMessage.id}\` si necesitas cambiar al ganador)*`);
            else await gwMessage.reply(`😔 Nadie participó en el sorteo de **${premio}**.`);
        }, ms);
        return;
    }

    if (interaction.isButton() && ['participar_sorteo', 'ver_participantes'].includes(interaction.customId)) {
        const gw = giveaways.get(interaction.message.id);
        if (!gw) return interaction.reply({ content: '<a:eao:1530361045066055790> Este sorteo ya caducó o no existe.', ephemeral: true });
        
        if (interaction.customId === 'participar_sorteo') {
            if (gw.ended) return interaction.reply({ content: '<a:eao:1530361045066055790> El sorteo ya terminó.', ephemeral: true });
            if (gw.participants.has(interaction.user.id)) {
                gw.participants.delete(interaction.user.id);
                updateGiveawayEmbed(gw);
                return interaction.reply({ content: '🚪 Saliste del sorteo.', ephemeral: true });
            } else {
                gw.participants.add(interaction.user.id);
                updateGiveawayEmbed(gw);
                return interaction.reply({ content: '🎉 ¡Estás participando en el sorteo!', ephemeral: true });
            }
        }

        if (interaction.customId === 'ver_participantes') {
            const list = Array.from(gw.participants).map(id => `<@${id}>`).join(', ');
            return interaction.reply({ content: `**Participantes (${gw.participants.size}):**\n${list || 'Nadie se ha unido aún.'}`, ephemeral: true, allowedMentions: { users: [] } });
        }
    }

    if (!interaction.isChatInputCommand()) return;
    const { commandName } = interaction;
    const memberVoiceChannel = interaction.member?.voice?.channel;

    if (commandName === 'wlc') {
        const canal = interaction.options.getChannel('canal');
        await ServerData.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { welcomeChannel: canal.id },
            { upsert: true }
        );
        await interaction.reply({ content: `<a:Tic:1495072769820332226> Listo we, las bienvenidas ahora caerán en ${canal}.`, ephemeral: true });
    }
    else if (commandName === 'sorteo') {
        const modal = new ModalBuilder().setCustomId('sorteo_modal').setTitle('Crear un Sorteo');
        const duracionInput = new TextInputBuilder().setCustomId('duracion').setLabel('Duración (Ej: 10m, 2h, 1d)').setStyle(TextInputStyle.Short).setPlaceholder('10m').setRequired(true);
        const ganadoresInput = new TextInputBuilder().setCustomId('ganadores').setLabel('Número de Ganadores').setStyle(TextInputStyle.Short).setValue('1').setRequired(true);
        const premioInput = new TextInputBuilder().setCustomId('premio').setLabel('Premio').setStyle(TextInputStyle.Short).setRequired(true);
        const descInput = new TextInputBuilder().setCustomId('descripcion').setLabel('Descripción (Reglas, Requisitos...)').setStyle(TextInputStyle.Paragraph).setRequired(false);
        modal.addComponents(new ActionRowBuilder().addComponents(duracionInput), new ActionRowBuilder().addComponents(ganadoresInput), new ActionRowBuilder().addComponents(premioInput), new ActionRowBuilder().addComponents(descInput));
        await interaction.showModal(modal);
    }
    else if (commandName === 'reroll') {
        const gwId = interaction.options.getString('id');
        const gw = giveaways.get(gwId);
        if (!gw) return interaction.reply({ content: '<a:eao:1530361045066055790> No encontré un sorteo.', ephemeral: true });
        if (!gw.ended) return interaction.reply({ content: '<a:eao:1530361045066055790> Aún no termina.', ephemeral: true });
        if (gw.participants.size === 0) return interaction.reply({ content: '<a:eao:1530361045066055790> Nadie participó.', ephemeral: true });
        const participantsArray = Array.from(gw.participants);
        const newWinnerId = participantsArray[Math.floor(Math.random() * participantsArray.length)];
        await interaction.reply(`🎉 **¡REROLL!** 🎉\n¡Felicidades <@${newWinnerId}>! Ganaste el reroll de **${gw.prize}**.`);
    }
    else if (commandName === 'join') {
        if (!memberVoiceChannel) return interaction.reply({ content: '<a:eao:1530361045066055790> Métete a un vc primero pendejo :v', ephemeral: true });
        const connection = joinVoiceChannel({ channelId: memberVoiceChannel.id, guildId: interaction.guild.id, adapterCreator: interaction.guild.voiceAdapterCreator });
        connection.subscribe(player);
        await interaction.reply(`<a:Osi:1495102958432419910> Me meti a **${memberVoiceChannel.name}**, ahora no chingues we`);
    }
    else if (commandName === 'leave') {
        const connection = getVoiceConnection(interaction.guild.id);
        if (!connection) return interaction.reply({ content: '<a:eao:1530361045066055790> No estoy en un vc.', ephemeral: true });
        connection.destroy();
        await interaction.reply('<:2cochon:1525032398952202321> Me voy we alv');
    }
    else if (commandName === 'tts') {
        const connection = getVoiceConnection(interaction.guild.id);
        if (!connection) return interaction.reply({ content: '<a:eao:1530361045066055790> Usa /join primero', ephemeral: true });
        const texto = interaction.options.getString('mensaje');
        await interaction.reply(`<a:Tic:1495072769820332226> Listo we, dije: "${texto}"`);
        const url = googleTTS.getAudioUrl(texto, { lang: 'es', slow: false, host: 'https://translate.google.com' });
        const resource = createAudioResource(url);
        player.play(resource);
    }
    else if (commandName === 'stage_up') {
        const botMember = interaction.guild.members.me;
        if (!botMember.voice.channel || botMember.voice.channel.type !== ChannelType.GuildStageVoice) return interaction.reply({ content: '<a:eao:1530361045066055790> No estamos en un Stage.', ephemeral: true });
        await botMember.voice.setSuppressed(false);
        await interaction.reply('<:2chasseurgold:1525032
